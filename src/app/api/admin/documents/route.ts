import { NextResponse } from 'next/server';
import { getAuthAdmin, sbAdmin, unauthorized } from '@/lib/apiAuth';
import { sendEmailToDriver } from '@/lib/notify';
import { syncVerificationForRole } from '@/lib/documentVerificationSync';
import {
  buildDocumentSummary,
  classifyDocumentGroup,
  docTypeLabel,
  isExpired,
  isExpiryRequired,
  isValidDocType as isPolicyDocType,
  normalizeDocRole,
  validateExpiryValue,
  type DocRole,
  type DocumentLike,
} from '@/lib/documentPolicy';

const PAGE_SIZE = 30;

type ProfileInfo = { name: string; photo: string | null; vehicle: string | null; vehicleType: string | null };

// GET /api/admin/documents
// - ?id=<uuid>            → fresh signed URL for single doc (lazy preview)
// - ?view=drivers         → all docs grouped by driver, with profile info
// - ?status=pending|all&page=N → legacy paginated flat list
export async function GET(req: Request) {
  const admin = await getAuthAdmin(req);
  if (!admin) return unauthorized();

  const url = new URL(req.url);
  const docId = url.searchParams.get('id');
  const view  = url.searchParams.get('view');

  // ── Lazy signed URL ────────────────────────────────────────────────────────
  if (docId) {
    const { data: doc, error } = await sbAdmin()
      .from('driver_documents')
      .select('file_path')
      .eq('id', docId)
      .single();
    if (error || !doc) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const { data: signed } = await sbAdmin()
      .storage.from('driver-documents')
      .createSignedUrl(doc.file_path as string, 600);
    return NextResponse.json({ signedUrl: signed?.signedUrl ?? null });
  }

  // ── Audit history for a doc ───────────────────────────────────────────────
  const auditId = url.searchParams.get('audit');
  if (auditId) {
    const { data: history, error: auditError } = await sbAdmin()
      .from('driver_document_audit')
      .select('id, action, admin_email, rejection_reason, created_at')
      .eq('doc_id', auditId)
      .order('created_at', { ascending: false })
      .limit(50);
    if (auditError) return NextResponse.json({ error: auditError.message }, { status: 500 });
    return NextResponse.json({ history: history || [] });
  }

  // ── Grouped by driver view ─────────────────────────────────────────────────
  if (view === 'drivers') {
    const roleParam    = url.searchParams.get('role')        || 'all';
    if (!['all', 'driver', 'tecnico', 'client', 'vendedor'].includes(roleParam)) {
      return NextResponse.json({ error: 'Rol inválido' }, { status: 400 });
    }
    const cursorEmail  = url.searchParams.get('cursor')      || '';
    const cursorRole   = url.searchParams.get('cursorRole')  || '';
    const pageLimit    = Math.min(100, Math.max(1, parseInt(url.searchParams.get('limit') || '30', 10)));

    // ── Step 1: Get paginated unique (email, role) pairs via RPC ──────────────
    // Fetches PAGE_SIZE+1 to detect hasMore without a COUNT query.
    type PairRow = { driver_email: string; drole: string };
    const { data: pairs, error: pairError } = await sbAdmin()
      .rpc('get_driver_doc_groups', {
        p_role:         roleParam,
        p_cursor_email: cursorEmail,
        p_cursor_role:  cursorRole,
        p_limit:        pageLimit + 1,
      });
    if (pairError) return NextResponse.json({ error: pairError.message }, { status: 500 });

    const hasMore   = (pairs?.length ?? 0) > pageLimit;
    const pagePairs = ((pairs as PairRow[]) || []).slice(0, pageLimit);

    if (pagePairs.length === 0) {
      return NextResponse.json({ drivers: [], total: 0, nextCursor: null, hasMore: false });
    }

    const emails     = [...new Set(pagePairs.map(p => p.driver_email))];
    const validKeys  = new Set(pagePairs.map(p => `${p.driver_email}__${p.drole}`));

    // ── Step 2: Fetch docs only for the page's emails ────────────────────────
    let docsQuery = sbAdmin()
      .from('driver_documents')
      .select('id, driver_email, role, doc_type, file_path, status, rejection_reason, expires_at, reviewed_at, created_at, updated_at')
      .in('driver_email', emails);
    if (roleParam !== 'all') docsQuery = docsQuery.eq('role', roleParam);

    const { data: docs, error } = await docsQuery;
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    // Group by email+role — only doc types válidos según la política compartida.
    const grouped = new Map<string, { email: string; role: string; docs: DocumentLike[] }>();
    for (const doc of docs || []) {
      const docRole = normalizeDocRole(String(doc.role));
      if (!docRole || !isPolicyDocType(docRole, String(doc.doc_type))) continue;
      const key = `${doc.driver_email}__${doc.role}`;
      if (!validKeys.has(key)) continue; // don't include docs that leaked from adjacent emails
      if (!grouped.has(key)) {
        grouped.set(key, { email: String(doc.driver_email), role: String(doc.role), docs: [] });
      }
      grouped.get(key)!.docs.push(doc as DocumentLike);
    }

    const driverEmails  = [...new Set(pagePairs.filter(p => p.drole === 'driver').map(p => p.driver_email))];
    const tecnicoEmails = [...new Set(pagePairs.filter(p => p.drole === 'tecnico').map(p => p.driver_email))];
    const clientEmails  = [...new Set(pagePairs.filter(p => p.drole === 'client').map(p => p.driver_email))];
    const vendorEmails  = [...new Set(pagePairs.filter(p => p.drole === 'vendedor').map(p => p.driver_email))];

    const profiles: Record<string, ProfileInfo> = {};

    if (driverEmails.length > 0) {
      const { data: dProfiles } = await sbAdmin()
        .from('driver_profiles')
        .select('email, first_name, last_name, profile_photo, transport_mode, license_plate')
        .in('email', driverEmails);
      for (const p of dProfiles || []) {
        const name    = [p.first_name, p.last_name].filter(Boolean).join(' ') || p.email;
        const vehicle = p.transport_mode
          ? `${p.transport_mode}${p.license_plate ? ' · ' + String(p.license_plate).toUpperCase() : ''}`
          : null;
        profiles[`${p.email}__driver`] = {
          name,
          photo: p.profile_photo || null,
          vehicle,
          vehicleType: p.transport_mode || null,
        };
      }
    }

    if (tecnicoEmails.length > 0) {
      const { data: tSettings } = await sbAdmin()
        .from('tecnico_settings')
        .select('email, first_name, last_name, profile_photo')
        .in('email', tecnicoEmails);
      for (const p of tSettings || []) {
        const name = [p.first_name, p.last_name].filter(Boolean).join(' ') || p.email;
        profiles[`${p.email}__tecnico`] = { name, photo: p.profile_photo || null, vehicle: null, vehicleType: null };
      }
    }

    if (clientEmails.length > 0) {
      const { data: cProfiles } = await sbAdmin()
        .from('client_profiles')
        .select('email, display_name, photo_url')
        .in('email', clientEmails);
      for (const p of cProfiles || []) {
        profiles[`${p.email}__client`] = {
          name: p.display_name || p.email,
          photo: p.photo_url || null,
          vehicle: null,
          vehicleType: null,
        };
      }
    }

    if (vendorEmails.length > 0) {
      const { data: vUsers } = await sbAdmin()
        .from('users')
        .select('email')
        .eq('role', 'vendedor')
        .in('email', vendorEmails);
      for (const p of vUsers || []) {
        profiles[`${p.email}__vendedor`] = {
          name: p.email,
          photo: null,
          vehicle: null,
          vehicleType: null,
        };
      }
    }

    const drivers = [...grouped.values()].map(g => {
      const role = normalizeDocRole(g.role) as DocRole | null;
      const summary = role
        ? buildDocumentSummary(role, g.docs, { evaluateAllVehicles: role === 'driver' })
        : null;
      return {
        ...g,
        profile: profiles[`${g.email}__${g.role}`] || { name: g.email, photo: null, vehicle: null, vehicleType: null },
        summary,
        classification: role ? classifyDocumentGroup(role, g.docs) : 'incompletos',
      };
    });

    // Sort within the page: oldest pending doc first
    drivers.sort((a, b) => {
      type D = { status: string; created_at: string };
      const oldestPending = (g: { docs: unknown[] }) => {
        const pending = (g.docs as D[]).filter(d => d.status === 'pending').sort((x, y) => x.created_at.localeCompare(y.created_at));
        return pending[0]?.created_at ?? '9999';
      };
      return oldestPending(a).localeCompare(oldestPending(b));
    });

    const lastPair  = pagePairs[pagePairs.length - 1];
    const nextCursor = hasMore ? { email: lastPair.driver_email, role: lastPair.drole } : null;

    return NextResponse.json({ drivers, total: drivers.length, nextCursor, hasMore });
  }

  // ── Paginated flat list (legacy) ───────────────────────────────────────────
  const statusFilter = url.searchParams.get('status');
  const page = Math.max(0, parseInt(url.searchParams.get('page') || '0', 10));

  let query = sbAdmin()
    .from('driver_documents')
    .select('id, driver_email, role, doc_type, file_path, status, rejection_reason, expires_at, created_at, updated_at', { count: 'exact' })
    .order('created_at', { ascending: false })
    .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);

  if (statusFilter && statusFilter !== 'all') {
    query = query.eq('status', statusFilter);
  }

  const { data, error, count } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({
    docs: data || [],
    total: count ?? 0,
    page,
    pageSize: PAGE_SIZE,
    hasMore: (count ?? 0) > (page + 1) * PAGE_SIZE,
  });
}

// PATCH /api/admin/documents  { id, status, rejection_reason?, previous_status }
export async function PATCH(req: Request) {
  const admin = await getAuthAdmin(req);
  if (!admin) return unauthorized();

  const body = await req.json().catch(() => null);
  const { id, status, rejection_reason, previous_status, expires_at } = body || {};

  if (!id || !['approved', 'rejected', 'pending'].includes(status)) {
    return NextResponse.json({ error: 'Datos inválidos' }, { status: 400 });
  }

  // Validate rejection_reason length
  if (rejection_reason && typeof rejection_reason === 'string' && rejection_reason.length > 500) {
    return NextResponse.json({ error: 'Motivo demasiado largo (máx 500 caracteres)' }, { status: 400 });
  }

  // Fetch the current row first: necesitamos conocer rol, tipo y vencimiento
  // para validar la aprobación y para sincronizar la verificación.
  const { data: current, error: currentError } = await sbAdmin()
    .from('driver_documents')
    .select('id, driver_email, role, doc_type, status, expires_at')
    .eq('id', id)
    .maybeSingle();

  if (currentError) return NextResponse.json({ error: currentError.message }, { status: 500 });
  if (!current) return NextResponse.json({ error: 'Documento no encontrado' }, { status: 404 });

  const docRole = normalizeDocRole(current.role);
  if (!docRole || !isPolicyDocType(docRole, current.doc_type)) {
    return NextResponse.json({ error: 'Tipo de documento inválido' }, { status: 400 });
  }

  const expiry = validateExpiryValue(expires_at);
  if (!expiry.ok) return NextResponse.json({ error: expiry.error }, { status: 400 });

  const effectiveExpiry = expiry.provided ? expiry.value : (current.expires_at ?? null);

  if (status === 'approved') {
    if (isExpiryRequired(docRole, current.doc_type)) {
      if (!effectiveExpiry) {
        return NextResponse.json({ error: 'Este documento requiere fecha de vencimiento para aprobarse' }, { status: 400 });
      }
      if (isExpired(effectiveExpiry)) {
        return NextResponse.json({ error: 'No podés aprobar un documento vencido. Actualizá la fecha.' }, { status: 400 });
      }
    }
  }

  const update: Record<string, unknown> = {
    status,
    reviewed_by: admin.email,
    reviewed_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  if (status === 'rejected') update.rejection_reason = (rejection_reason || '').trim().slice(0, 500);
  if (status === 'approved') update.rejection_reason = null;
  if (expiry.provided) update.expires_at = expiry.value;

  // Optimistic lock: only update if status hasn't changed since the client last fetched
  let query = sbAdmin()
    .from('driver_documents')
    .update(update)
    .eq('id', id);

  if (previous_status) {
    query = query.eq('status', previous_status);
  }

  const { data: updated, error } = await query.select('id, status, driver_email, doc_type').single();

  if (error) {
    // If no row was updated (status changed by another admin), return 409
    if (error.code === 'PGRST116') {
      return NextResponse.json({ error: 'El documento ya fue modificado por otro admin. Actualizá la lista.' }, { status: 409 });
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  // Log to audit table (fire-and-forget, non-blocking)
  if (updated) {
    sbAdmin()
      .from('driver_document_audit')
      .insert({
        doc_id: id,
        driver_email: updated.driver_email,
        doc_type: updated.doc_type,
        action: status,
        admin_email: admin.email,
        rejection_reason: status === 'rejected' ? (rejection_reason || '').trim().slice(0, 500) : null,
        created_at: new Date().toISOString(),
      })
      .then(() => {})
      .catch(() => {}); // non-fatal — table may not exist yet
  }

  // Notify driver/tecnico of the decision (fire-and-forget, non-blocking).
  // Si sólo se actualiza la fecha de un documento ya aprobado, no se repite
  // el aviso al usuario.
  const statusChanged = current.status !== status;
  if (updated && statusChanged && (status === 'approved' || status === 'rejected')) {
    notifyDocDecision(updated.driver_email, updated.doc_type, status, rejection_reason).catch(() => {});
  }

  // Auto-sync verification state for every role. Los documentos aprobados
  // (y vigentes) son la fuente de verdad de la verificación. Se espera la
  // sincronización para que el estado quede consistente al responder.
  if (updated) {
    await syncVerificationForRole(updated.driver_email, docRole).catch(() => {});
  }

  return NextResponse.json({ ok: true });
}

/** Send in-app notification to driver/tecnico when their document is reviewed */
async function notifyDocDecision(email: string, docType: string, status: 'approved' | 'rejected', reason?: string) {
  const docLabel = docTypeLabel(docType);
  const message = status === 'approved'
    ? `Tu documento "${docLabel}" fue aprobado ✅`
    : `Tu documento "${docLabel}" fue rechazado ❌${reason ? `: ${reason}` : ''}`;

  // Store notification in DB for in-app display
  await sbAdmin()
    .from('notifications')
    .insert({
      user_email: email,
      type: `doc_${status}`,
      message,
      read: false,
      created_at: new Date().toISOString(),
    })
    .single()
    .catch(() => {}); // table may not exist yet — non-fatal

  // Send email to the driver/tecnico
  const subject = status === 'approved'
    ? `Tu documento "${docLabel}" fue aprobado — Tukitask`
    : `Tu documento "${docLabel}" fue rechazado — Tukitask`;
  const html = status === 'approved'
    ? `<p>¡Hola! Tu documento <strong>${docLabel}</strong> fue <strong>aprobado ✅</strong>.</p><p>Ya podés continuar con el proceso de registro en Tukitask.</p>`
    : `<p>Tu documento <strong>${docLabel}</strong> fue <strong>rechazado ❌</strong>.</p>${reason ? `<p><strong>Motivo:</strong> ${reason}</p>` : ''}<p>Por favor revisá y volvé a subir el documento desde la configuración de tu cuenta.</p>`;
  await sendEmailToDriver(email, subject, message, html).catch(() => {});
}

