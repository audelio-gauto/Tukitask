import { NextResponse } from 'next/server';
import { serverError } from '@/lib/apiError';
import { sbAdmin, getAuthUser, unauthorized, forbidden } from '@/lib/apiAuth';
import { allowRequest } from '@/lib/rateLimit';
import { validateDocumentBuffer } from '@/lib/documentFile';
import { clearUploadIntent, recordUploadIntent } from '@/lib/documentUploads';
import {
  allowedUploadRoles,
  buildDocumentSummary,
  getRequiredDocTypes,
  isExpiryRequired,
  isValidDocType,
  normalizeDocRole,
  userRoleToDocRole,
  validateExpiryValue as validateExpiry,
  VEHICLE_TYPES,
  type DocRole,
  type DocumentLike,
} from '@/lib/documentPolicy';

const BUCKET = 'driver-documents';
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_BASE64_LENGTH = Math.ceil((MAX_FILE_BYTES * 4) / 3) + 1024;

// sharp, Buffer y crypto.randomUUID requieren el runtime Node.js.
export const runtime = 'nodejs';

const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

// Se mantienen estos exports por compatibilidad con imports existentes.
export const VALID_CLIENT_DOCS = ['selfie_cedula', 'cedula_frente'];
export const VALID_VENDOR_DOCS = ['cedula_frente', 'ruc_documento', 'constancia_bancaria', 'registro_comercial'];
export const TECNICO_DOC_COUNT = 4;
export const DRIVER_PERSONAL_COUNT = 7;

function normalizeEmail(value: unknown): string {
  return String(value ?? '').trim().toLowerCase();
}

function mimeToExtension(mime: string): string {
  if (mime === 'application/pdf') return 'pdf';
  if (mime === 'image/jpeg') return 'jpg';
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  return 'bin';
}

function safeEmailPath(email: string): string {
  return email.replace(/[^a-zA-Z0-9._-]/g, '_');
}

type ExpiryValidation = ReturnType<typeof validateExpiry>;

async function getUserRole(email: string): Promise<string | null> {
  const { data } = await sbAdmin()
    .from('users')
    .select('role')
    .eq('email', email)
    .maybeSingle();
  return (data as { role?: string } | null)?.role ?? null;
}

/**
 * Resuelve el rol de documentos en el servidor. Nunca confiamos en el rol
 * que manda el navegador: un cliente no puede subir documentos de driver.
 */
async function resolveDocRole(email: string, requestedRole: unknown): Promise<DocRole | null> {
  const userRole = await getUserRole(email);
  const allowed = allowedUploadRoles(userRole);
  const requested = normalizeDocRole(typeof requestedRole === 'string' ? requestedRole : null);
  const fallback = userRoleToDocRole(userRole);

  if (requested) return allowed.includes(requested) ? requested : null;
  return fallback && allowed.includes(fallback) ? fallback : null;
}

async function getCurrentDocument(email: string, role: DocRole, docType: string) {
  const { data } = await sbAdmin()
    .from('driver_documents')
    .select('id, file_path, status, expires_at')
    .eq('driver_email', email)
    .eq('role', role)
    .eq('doc_type', docType)
    .maybeSingle();
  return data as { id?: string; file_path?: string; status?: string; expires_at?: string | null } | null;
}

async function removeStorageFile(path: string | null | undefined) {
  if (!path) return;
  try {
    await sbAdmin().storage.from(BUCKET).remove([path]);
  } catch {
    /* limpieza best-effort */
  }
}

/** Descarta un archivo recién subido y su intent de limpieza. */
async function discardUploadedFile(path: string) {
  await removeStorageFile(path);
  await clearUploadIntent(path).catch(() => {});
}

/**
 * Guarda la metadata. Si la subida es un reemplazo, conserva la fecha de
 * vencimiento anterior cuando el cliente no envía una nueva.
 */
async function persistDocument(params: {
  email: string;
  role: DocRole;
  docType: string;
  filePath: string;
  expiry: ExpiryValidation;
}): Promise<{ error?: string; expiresAt: string | null; resetToPending: true }> {
  const { email, role, docType, filePath, expiry } = params;
  const current = await getCurrentDocument(email, role, docType);

  if (!expiry.ok) {
    return { error: expiry.error, expiresAt: null, resetToPending: true };
  }

  const effectiveExpiry = expiry.provided
    ? expiry.value
    : (current?.expires_at ?? null);

  const { error } = await sbAdmin()
    .from('driver_documents')
    .upsert({
      driver_email: email,
      role,
      doc_type: docType,
      file_path: filePath,
      status: 'pending',
      rejection_reason: null,
      reviewed_by: null,
      reviewed_at: null,
      expires_at: effectiveExpiry,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'driver_email,role,doc_type' });

  if (error) {
    await removeStorageFile(filePath);
    throw error;
  }

  // El archivo anterior ya no está referenciado. Se elimina para no acumular
  // documentos KYC antiguos en el bucket privado.
  if (current?.file_path && current.file_path !== filePath) {
    await removeStorageFile(current.file_path);
  }

  return { expiresAt: effectiveExpiry ?? null, resetToPending: true };
}

/**
 * Reencodea imágenes para quitar EXIF/GPS y reducir peso. Si sharp no puede
 * procesar el archivo (por ejemplo un PDF o una imagen exótica), se conserva
 * el original después de haber validado sus magic bytes.
 */
async function sanitizeUploadedImage(buffer: Buffer, mime: string): Promise<Buffer | null> {
  if (!mime.startsWith('image/')) return null;
  try {
    const sharp = (await import('sharp')).default;
    const output = await sharp(buffer, { failOn: 'error' })
      .rotate()
      .resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true })
      .toBuffer();
    return output.length > 0 ? output : null;
  } catch {
    return null;
  }
}

type UploadPayload = {
  action: 'legacy' | 'prepare' | 'complete';
  email: string;
  docType: string;
  role: DocRole;
  mimeType: string;
  base64?: string;
  buffer?: Buffer;
  size?: number;
  path?: string;
  expiry: ExpiryValidation;
};

async function parseUploadPayload(req: Request, user: { id: string; email: string }): Promise<UploadPayload | NextResponse> {
  const contentType = req.headers.get('content-type') || '';
  let body: Record<string, unknown>;

  if (contentType.includes('multipart/form-data')) {
    const form = await req.formData();
    const fileValue = form.get('file');
    const file = fileValue && typeof fileValue === 'object' && 'arrayBuffer' in fileValue
      ? fileValue as File
      : null;
    if (!file) return NextResponse.json({ error: 'Archivo requerido' }, { status: 400 });
    if (file.size > MAX_FILE_BYTES) {
      return NextResponse.json({ error: 'El archivo no puede superar los 10 MB' }, { status: 413 });
    }
    body = {
      action: form.get('action') || 'legacy',
      email: form.get('email'),
      doc_type: form.get('doc_type'),
      role: form.get('role'),
      mimeType: file.type,
      size: file.size,
      expires_at: form.get('expires_at') ?? undefined,
      buffer: Buffer.from(await file.arrayBuffer()),
    };
  } else {
    body = await req.json().catch(() => ({}));
    if (typeof body.base64 === 'string') {
      const base64 = body.base64.replace(/^data:[^;]+;base64,/, '');
      if (base64.length > MAX_BASE64_LENGTH) {
        return NextResponse.json({ error: 'El archivo no puede superar los 10 MB' }, { status: 413 });
      }
      body.base64 = base64;
      body.size = Math.floor((base64.length * 3) / 4);
      body.buffer = Buffer.from(base64, 'base64');
    }
  }

  const action = body.action === 'prepare' || body.action === 'complete' ? body.action : 'legacy';
  const email = normalizeEmail(body.email);
  const docType = String(body.doc_type ?? '').trim();
  const mimeType = String(body.mimeType ?? '').trim().toLowerCase();
  const size = Number(body.size ?? (body.buffer as Buffer | undefined)?.length ?? 0);

  if (!email || email !== user.email) return forbidden();

  const role = await resolveDocRole(email, body.role);
  if (!role) return forbidden('Rol no permitido para subir documentos');
  if (!docType || !isValidDocType(role, docType)) {
    return NextResponse.json({ error: 'Tipo de documento inválido' }, { status: 400 });
  }

  if (!ALLOWED_MIME.includes(mimeType)) {
    return NextResponse.json({ error: 'Tipo de archivo no permitido' }, { status: 400 });
  }
  if (!Number.isFinite(size) || size <= 0 || size > MAX_FILE_BYTES) {
    return NextResponse.json({ error: 'El archivo no puede superar los 10 MB' }, { status: 400 });
  }

  const expiry = validateExpiry(body.expires_at);
  if (!expiry.ok) return NextResponse.json({ error: expiry.error }, { status: 400 });

  if (action === 'complete') {
    const path = typeof body.path === 'string' ? body.path.trim() : '';
    if (!path) return NextResponse.json({ error: 'Falta la ruta del archivo' }, { status: 400 });
    return { action, email, docType, role, mimeType, path, size, expiry };
  }

  const buffer = body.buffer as Buffer | undefined;
  if (action === 'legacy' && (!buffer || buffer.length === 0)) {
    return NextResponse.json({ error: 'Archivo requerido' }, { status: 400 });
  }
  if (action === 'legacy' && buffer && buffer.length > MAX_FILE_BYTES) {
    return NextResponse.json({ error: 'El archivo no puede superar los 10 MB' }, { status: 400 });
  }

  return { action, email, docType, role, mimeType, base64: body.base64 as string | undefined, buffer, size, expiry };
}

/** GET: devuelve documentos + resumen/checklist del usuario autenticado. */
export async function GET(req: Request) {
  const user = await getAuthUser(req);
  if (!user) return unauthorized();

  const { searchParams } = new URL(req.url);
  const email = normalizeEmail(searchParams.get('email') || user.email);

  // Prevenir IDOR: solo puede ver sus propios documentos
  if (email !== user.email) return forbidden();

  const { data, error } = await sbAdmin()
    .from('driver_documents')
    .select('id, doc_type, role, status, rejection_reason, expires_at, created_at, updated_at')
    .eq('driver_email', email)
    .order('updated_at', { ascending: false });

  if (error) return serverError(error);

  const docs = ((data || []) as DocumentLike[]).filter(d => {
    const role = normalizeDocRole(d.role);
    return role !== null && isValidDocType(role, d.doc_type);
  });

  const userRole = await getUserRole(user.email);
  const actualRole = userRoleToDocRole(userRole);

  let vehicleType = 'moto';
  if (actualRole === 'driver') {
    const { data: profile } = await sbAdmin()
      .from('driver_profiles')
      .select('transport_mode')
      .eq('email', email)
      .maybeSingle();
    if (profile?.transport_mode) vehicleType = String(profile.transport_mode);
  }

  const roles: DocRole[] = ['driver', 'tecnico', 'client', 'vendedor'];
  const summaries = Object.fromEntries(
    roles.map(role => {
      const roleDocs = docs.filter(d => normalizeDocRole(d.role) === role);
      return [role, buildDocumentSummary(role, roleDocs, role === 'driver' ? { vehicleType } : undefined)];
    }),
  );

  return NextResponse.json({
    docs,
    role: actualRole,
    vehicleType,
    summary: actualRole ? summaries[actualRole] : null,
    summaries,
    vehicleSummaries: actualRole === 'driver'
      ? VEHICLE_TYPES.map(v => buildDocumentSummary('driver', docs.filter(d => normalizeDocRole(d.role) === 'driver'), { vehicleType: v.value }))
      : [],
    required: actualRole ? getRequiredDocTypes(actualRole, actualRole === 'driver' ? { vehicleType } : undefined) : [],
  });
}

/**
 * POST:
 *  - { action: 'prepare' }  → URL firmada para subir directo a Storage
 *  - { action: 'complete' } → valida el archivo ya subido y guarda metadata
 *  - JSON/multipart con base64/file → compatibilidad con clientes anteriores
 */
export async function POST(req: Request) {
  const user = await getAuthUser(req);
  if (!user) return unauthorized();

  try {
    const payload = await parseUploadPayload(req, user);
    if (payload instanceof NextResponse) return payload;

    const { action, email, docType, role, mimeType, expiry } = payload;

    if (action === 'prepare') {
      const allowed = await allowRequest(`rl:doc-prepare:${user.id}`, 30, 3600);
      if (!allowed) {
        return NextResponse.json({ error: 'Demasiadas subidas. Intentá en unos minutos.' }, { status: 429 });
      }

      const filePath = `${role}/${safeEmailPath(email)}/${docType}_${Date.now()}_${crypto.randomUUID()}.${mimeToExtension(mimeType)}`;
      const { data, error } = await sbAdmin()
        .storage
        .from(BUCKET)
        .createSignedUploadUrl(filePath, { upsert: false });

      if (error || !data) return serverError(error, 'createSignedUploadUrl');

      // Best-effort: si la migración 126 todavía no se aplicó, la subida
      // directa debe seguir funcionando igual.
      try {
        await recordUploadIntent({ path: filePath, email, role, docType });
      } catch (intentError) {
        console.warn('[upload-driver-doc] no se pudo registrar upload intent:', intentError);
      }

      return NextResponse.json({
        direct: true,
        path: filePath,
        token: data.token,
        signedUrl: data.signedUrl,
      });
    }

    if (action === 'complete') {
      const allowed = await allowRequest(`rl:doc-complete:${user.id}`, 30, 3600);
      if (!allowed) {
        return NextResponse.json({ error: 'Demasiadas subidas. Intentá en unos minutos.' }, { status: 429 });
      }

      const path = payload.path as string;
      const expectedPrefix = `${role}/${safeEmailPath(email)}/${docType}_`;
      if (!path.startsWith(expectedPrefix) || path.includes('..') || path.includes('\\')) {
        return NextResponse.json({ error: 'Ruta de archivo inválida' }, { status: 400 });
      }

      const storage = sbAdmin().storage.from(BUCKET);
      const { data: info, error: infoError } = await storage.info(path);
      if (infoError || !info) {
        return NextResponse.json({ error: 'No encontramos el archivo subido' }, { status: 400 });
      }

      const uploadedSize = Number(info.size ?? 0);
      const uploadedMime = String(info.contentType ?? '').toLowerCase();
      if (!Number.isFinite(uploadedSize) || uploadedSize <= 0 || uploadedSize > MAX_FILE_BYTES) {
        await discardUploadedFile(path);
        return NextResponse.json({ error: 'El archivo no puede superar los 10 MB' }, { status: 400 });
      }
      if (!ALLOWED_MIME.includes(uploadedMime)) {
        await discardUploadedFile(path);
        return NextResponse.json({ error: 'Tipo de archivo no permitido' }, { status: 400 });
      }

      const { data: blob, error: downloadError } = await storage.download(path);
      if (downloadError || !blob) {
        await discardUploadedFile(path);
        return serverError(downloadError, 'download uploaded document');
      }

      const buffer = Buffer.from(await blob.arrayBuffer());
      const fileError = validateDocumentBuffer(buffer, uploadedMime);
      if (fileError) {
        await discardUploadedFile(path);
        return NextResponse.json({ error: fileError }, { status: 400 });
      }

      // Quita metadatos EXIF/GPS de las imágenes. Si sharp falla, el archivo
      // original sigue siendo válido porque ya se comprobaron sus magic bytes.
      const sanitized = await sanitizeUploadedImage(buffer, uploadedMime);
      if (sanitized) {
        try {
          await storage.upload(path, sanitized, { contentType: uploadedMime, upsert: true });
        } catch {
          /* el original sigue disponible */
        }
      }

      let saved: Awaited<ReturnType<typeof persistDocument>>;
      try {
        saved = await persistDocument({
          email, role, docType, filePath: path, expiry,
        });
      } catch (persistError) {
        // El archivo ya está en Storage pero no quedó registrado en la base.
        // Se elimina para no dejar basura ni un intent que nunca se complete.
        await discardUploadedFile(path);
        throw persistError;
      }
      await clearUploadIntent(path).catch(() => {});

      return NextResponse.json({
        success: true,
        status: 'pending',
        expires_at: saved.expiresAt,
      });
    }

    // ── Compatibilidad: subida vía API (base64 o multipart) ────────────────
    const allowed = await allowRequest(`rl:doc-upload:${user.id}`, 20, 3600);
    if (!allowed) {
      return NextResponse.json({ error: 'Demasiadas subidas. Intentá en unos minutos.' }, { status: 429 });
    }

    const buffer = payload.buffer as Buffer;
    const fileError = validateDocumentBuffer(buffer, mimeType);
    if (fileError) {
      return NextResponse.json({ error: fileError }, { status: 400 });
    }

    const sanitized = await sanitizeUploadedImage(buffer, mimeType);
    const finalBuffer = sanitized ?? buffer;
    const filePath = `${role}/${safeEmailPath(email)}/${docType}_${Date.now()}_${crypto.randomUUID()}.${mimeToExtension(mimeType)}`;

    const { error: uploadError } = await sbAdmin()
      .storage
      .from(BUCKET)
      .upload(filePath, finalBuffer, { contentType: mimeType, upsert: false });

    if (uploadError) return serverError(uploadError, 'upload document');

    const saved = await persistDocument({
      email, role, docType, filePath, expiry,
    });

    return NextResponse.json({
      success: true,
      status: 'pending',
      expires_at: saved.expiresAt,
    });
  } catch (err) {
    return serverError(err, 'upload-driver-doc');
  }
}

/** PATCH: actualiza la fecha de vencimiento de un documento existente. */
export async function PATCH(req: Request) {
  const user = await getAuthUser(req);
  if (!user) return unauthorized();

  try {
    const body = await req.json().catch(() => ({}));
    const email = normalizeEmail(body.email);
    if (!email || email !== user.email) return forbidden();

    const docType = String(body.doc_type ?? '').trim();
    if (!docType) return NextResponse.json({ error: 'Tipo de documento inválido' }, { status: 400 });

    const allowed = await allowRequest(`rl:doc-expiry:${user.id}`, 60, 3600);
    if (!allowed) {
      return NextResponse.json({ error: 'Demasiadas actualizaciones. Intentá en unos minutos.' }, { status: 429 });
    }

    const expiry = validateExpiry(body.expires_at);
    if (!expiry.ok) return NextResponse.json({ error: expiry.error }, { status: 400 });

    // El rol también se resuelve en el servidor. Si el body trae role se
    // valida; si no, buscamos la fila entre los roles permitidos para no
    // pisar documentos de driver con los de cliente de la misma persona.
    const requestedRole = normalizeDocRole(typeof body.role === 'string' ? body.role : null);
    const allowedRoles = allowedUploadRoles(await getUserRole(email));
    if (requestedRole && !allowedRoles.includes(requestedRole)) {
      return forbidden('Rol no permitido para actualizar documentos');
    }

    const candidates = requestedRole ? [requestedRole] : allowedRoles;
    let role: DocRole | null = null;
    let current: Awaited<ReturnType<typeof getCurrentDocument>> = null;
    let validCandidate = false;
    for (const candidate of candidates) {
      if (!isValidDocType(candidate, docType)) continue;
      validCandidate = true;
      const row = await getCurrentDocument(email, candidate, docType);
      if (row?.id) {
        role = candidate;
        current = row;
        break;
      }
    }

    if (!role || !current?.id) {
      return NextResponse.json(
        { error: validCandidate ? 'Primero subí el documento' : 'Tipo de documento inválido' },
        { status: validCandidate ? 404 : 400 },
      );
    }

    const nextExpiry = expiry.provided ? expiry.value : (current.expires_at ?? null);
    const changed = (current.expires_at ?? null) !== nextExpiry;
    const needsReview = current.status === 'approved' && changed;

    const update: Record<string, unknown> = {
      expires_at: nextExpiry,
      updated_at: new Date().toISOString(),
    };
    if (needsReview) {
      update.status = 'pending';
      update.reviewed_by = null;
      update.reviewed_at = null;
      update.rejection_reason = null;
    }

    const { error } = await sbAdmin()
      .from('driver_documents')
      .update(update)
      .eq('id', current.id);

    if (error) return serverError(error);
    return NextResponse.json({
      success: true,
      resetToPending: needsReview,
      expires_at: nextExpiry,
      requiresExpiry: isExpiryRequired(role, docType),
    });
  } catch (err) {
    return serverError(err, 'upload-driver-doc PATCH');
  }
}
