import { sbAdmin } from './apiAuth';
import {
  buildDocumentSummary,
  normalizeDocRole,
  type DocRole,
  type DocumentLike,
} from './documentPolicy';
import { isMissingRelationOrFunction } from './supabaseErrors';

const OWNER_PAGE_SIZE = 200;
const OWNER_MAX_PAGES = 100;

/** Carga los documentos de un rol con los campos que usa la política. */
export async function getRoleDocs(email: string, role: DocRole): Promise<DocumentLike[]> {
  const { data, error } = await sbAdmin()
    .from('driver_documents')
    .select('doc_type, role, status, expires_at, created_at, updated_at')
    .eq('driver_email', email)
    .eq('role', role);
  if (error) throw error;
  return (data || []) as DocumentLike[];
}

/**
 * Recalcula el estado de verificación de un rol y lo persiste.
 * Los documentos aprobados y vigentes son la fuente de verdad.
 */
export async function syncVerificationForRole(email: string, role: DocRole): Promise<void> {
  const docs = await getRoleDocs(email, role);
  if (docs.length === 0) return;

  if (role === 'client') {
    const summary = buildDocumentSummary('client', docs);
    const verified = summary.operational;
    const { error } = await sbAdmin()
      .from('client_profiles')
      .upsert({
        email,
        is_verified: verified,
        verified_at: verified ? new Date().toISOString() : null,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'email' });
    if (error) throw error;
    return;
  }

  if (role === 'vendedor') {
    const summary = buildDocumentSummary('vendedor', docs);
    const status = summary.operational ? 'approved' : summary.hasRejected ? 'rejected' : 'pending';
    const { error } = await sbAdmin()
      .from('users')
      .update({
        verification_status: status,
        verified_at: summary.operational ? new Date().toISOString() : null,
        is_active: summary.operational,
        updated_at: new Date().toISOString(),
      })
      .eq('email', email);
    if (error) throw error;
    return;
  }

  if (role === 'driver') {
    const summary = buildDocumentSummary('driver', docs, { evaluateAllVehicles: true });
    const verified = summary.operational;
    const status = verified ? 'verified' : summary.hasRejected ? 'rejected' : 'pending';
    const { error } = await sbAdmin()
      .from('driver_profiles')
      .update({
        verified,
        verification_status: status,
        verified_at: verified ? new Date().toISOString() : null,
      })
      .eq('email', email);
    if (error) throw error;
    return;
  }

  const summary = buildDocumentSummary('tecnico', docs);
  const verified = summary.operational;
  const status = verified ? 'verified' : summary.hasRejected ? 'rejected' : 'pending';
  const { error } = await sbAdmin()
    .from('tecnico_settings')
    .update({
      verified,
      verification_status: status,
      verified_at: verified ? new Date().toISOString() : null,
      updated_at: new Date().toISOString(),
    })
    .eq('email', email);
  if (error) throw error;
}

export interface ExpiredVerificationSyncSummary {
  owners_found: number;
  owners_synced: number;
  errors: number;
  used_fallback: boolean;
  migration_pending: boolean;
}

interface Owner {
  email: string;
  role: DocRole;
}

function addOwner(map: Map<string, Owner>, email: unknown, role: unknown): void {
  const normalizedRole = normalizeDocRole(typeof role === 'string' ? role : null);
  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!normalizedRole || !normalizedEmail) return;
  map.set(`${normalizedEmail}__${normalizedRole}`, { email: normalizedEmail, role: normalizedRole });
}

/**
 * Busca dueños de documentos aprobados ya vencidos y vuelve a calcular su
 * verificación. Se ejecuta desde el cron diario. Usa una función RPC con
 * cursor para no traer la tabla completa; si la migración todavía no se
 * aplicó, cae a una consulta directa acotada.
 */
export async function syncExpiredDocumentVerifications(options?: {
  pageSize?: number;
  maxPages?: number;
}): Promise<ExpiredVerificationSyncSummary> {
  const pageSize = Math.min(500, Math.max(1, options?.pageSize ?? OWNER_PAGE_SIZE));
  const maxPages = Math.min(500, Math.max(1, options?.maxPages ?? OWNER_MAX_PAGES));
  const now = new Date().toISOString();
  const owners = new Map<string, Owner>();
  let errors = 0;
  let usedFallback = false;
  let migrationPending = false;
  let cursorEmail = '';
  let cursorRole = '';

  for (let page = 0; page < maxPages; page += 1) {
    type PairRow = { driver_email: string; drole: string };
    let rows: PairRow[] = [];

    if (!usedFallback) {
      const { data, error } = await sbAdmin().rpc('get_expired_document_owners', {
        p_cursor_email: cursorEmail,
        p_cursor_role: cursorRole,
        p_limit: pageSize,
      });
      if (error) {
        if (!isMissingRelationOrFunction(error)) {
          errors += 1;
          break;
        }
        usedFallback = true;
        migrationPending = true;
      } else {
        rows = (data || []) as PairRow[];
      }
    }

    if (usedFallback) {
      const { data, error } = await sbAdmin()
        .from('driver_documents')
        .select('driver_email, role')
        .eq('status', 'approved')
        .not('expires_at', 'is', null)
        .lte('expires_at', now)
        .order('driver_email', { ascending: true })
        .order('role', { ascending: true })
        .order('doc_type', { ascending: true })
        .range(page * pageSize, page * pageSize + pageSize - 1);
      if (error) {
        errors += 1;
        break;
      }
      rows = ((data || []) as { driver_email?: string; role?: string }[])
        .map(row => ({ driver_email: String(row.driver_email || ''), drole: String(row.role || '') }))
        .filter(row => row.driver_email && row.drole);
    }

    if (rows.length === 0) break;
    for (const row of rows) addOwner(owners, row.driver_email, row.drole);
    if (rows.length < pageSize) break;

    if (usedFallback) {
      // La consulta directa pagina por offset. El mapa de dueños deduplica
      // filas repetidas si un mismo usuario tiene varios documentos vencidos.
      continue;
    }
    const last = rows[rows.length - 1];
    cursorEmail = last.driver_email;
    cursorRole = last.drole;
  }

  let synced = 0;
  const ownerList = [...owners.values()];
  let nextIndex = 0;

  // Pequeño pool concurrente: suficiente para que el cron termine dentro del
  // límite de ejecución, sin disparar cientos de escrituras simultáneas.
  async function syncWorker(): Promise<void> {
    while (nextIndex < ownerList.length) {
      const owner = ownerList[nextIndex];
      nextIndex += 1;
      try {
        await syncVerificationForRole(owner.email, owner.role);
        synced += 1;
      } catch {
        errors += 1;
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(5, ownerList.length) }, () => syncWorker()),
  );

  return {
    owners_found: owners.size,
    owners_synced: synced,
    errors,
    used_fallback: usedFallback,
    migration_pending: migrationPending,
  };
}
