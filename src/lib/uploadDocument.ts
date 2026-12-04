'use client';

import { authFetch } from './authFetch';
import { supabase } from './supabaseClient';
import type { DocRole } from './documentPolicy';

const BUCKET = 'driver-documents';
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const COMPRESS_ABOVE_BYTES = 3 * 1024 * 1024;
const MAX_IMAGE_SIDE = 2400;
const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

export interface UploadDocumentResult {
  success?: true;
  expiresAt?: string | null;
  error?: string;
}

/** Convierte un File a base64 sin bloquear el hilo principal. */
function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      resolve(result.includes(',') ? result.slice(result.indexOf(',') + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error('No se pudo leer el archivo'));
    reader.readAsDataURL(file);
  });
}

/**
 * Reduce fotos grandes antes de subirlas. Los documentos siguen siendo
 * legibles (2400 px), pero evitamos que una foto de 12 MB falle o tarde
 * demasiado en redes móviles.
 */
async function compressImage(file: File): Promise<File> {
  if (!file.type.startsWith('image/')) return file;
  if (file.size <= COMPRESS_ABOVE_BYTES) return file;

  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close?.();

    const blob = await new Promise<Blob | null>(resolve => {
      canvas.toBlob(resolve, 'image/jpeg', 0.88);
    });
    if (!blob || blob.size === 0) return file;

    const baseName = file.name.replace(/\.[^.]+$/, '') || 'documento';
    return new File([blob], `${baseName}.jpg`, {
      type: 'image/jpeg',
      lastModified: Date.now(),
    });
  } catch {
    return file;
  }
}

async function prepareFile(file: File): Promise<File | { error: string }> {
  if (!ALLOWED_MIME.includes(file.type)) {
    return { error: 'Formato no soportado. Usá JPG, PNG, WebP o PDF.' };
  }
  if (file.size <= 0) return { error: 'El archivo está vacío.' };
  if (!file.type.startsWith('image/') && file.size > MAX_FILE_BYTES) {
    return { error: 'El archivo no puede superar los 10 MB.' };
  }

  const prepared = await compressImage(file);
  if (prepared.size > MAX_FILE_BYTES) {
    return { error: 'El archivo no puede superar los 10 MB.' };
  }
  return prepared;
}

async function legacyUpload(params: {
  email: string;
  docType: string;
  role: DocRole;
  file: File;
  expiresAt: string | null;
}): Promise<UploadDocumentResult> {
  const { email, docType, role, file, expiresAt } = params;
  if (file.size > 3_200_000) {
    return { error: 'No se pudo usar la subida segura. Reintentá con mejor conexión.' };
  }

  try {
    const base64 = await fileToBase64(file);
    const res = await authFetch('/api/upload-driver-doc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        doc_type: docType,
        base64,
        mimeType: file.type,
        role,
        expires_at: expiresAt,
      }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) return { error: json.error || 'No se pudo subir el documento.' };
    return { success: true, expiresAt: json.expires_at ?? expiresAt };
  } catch {
    return { error: 'Error de conexión al subir el documento.' };
  }
}

/**
 * Sube un documento directamente a Supabase Storage con una URL firmada.
 * La API sólo recibe metadata y el archivo no pasa por el límite de 4.5 MB
 * de las funciones de Vercel. Si el navegador no puede usar la subida
 * directa, se conserva el camino anterior como respaldo.
 */
export async function uploadDocumentFile(params: {
  file: File;
  docType: string;
  role: DocRole;
  expiresAt?: string | null;
}): Promise<UploadDocumentResult> {
  const { docType, role } = params;
  const expiresAt = params.expiresAt || null;

  const { data: { user } } = await supabase.auth.getUser();
  const email = (user?.email || '').toLowerCase();
  if (!email) return { error: 'Tenés que iniciar sesión de nuevo.' };

  const prepared = await prepareFile(params.file);
  if (!(prepared instanceof File)) return prepared;

  try {
    const prepareRes = await authFetch('/api/upload-driver-doc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'prepare',
        email,
        doc_type: docType,
        role,
        mimeType: prepared.type,
        size: prepared.size,
        expires_at: expiresAt,
      }),
    });
    const prepareJson = await prepareRes.json().catch(() => ({}));

    if (!prepareRes.ok) {
      // Errores de validación/permisos no se reintentan por el camino viejo.
      if (prepareRes.status !== 404 && prepareRes.status !== 501) {
        return { error: prepareJson.error || 'No se pudo iniciar la subida.' };
      }
    }

    if (prepareRes.ok && prepareJson.direct && prepareJson.path && prepareJson.token) {
      const { error: storageError } = await supabase.storage
        .from(BUCKET)
        .uploadToSignedUrl(prepareJson.path, prepareJson.token, prepared, {
          contentType: prepared.type,
        });

      if (!storageError) {
        const completeRes = await authFetch('/api/upload-driver-doc', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'complete',
            email,
            doc_type: docType,
            role,
            path: prepareJson.path,
            mimeType: prepared.type,
            size: prepared.size,
            expires_at: expiresAt,
          }),
        });
        const completeJson = await completeRes.json().catch(() => ({}));
        if (!completeRes.ok) {
          return { error: completeJson.error || 'El archivo se subió pero no se pudo registrar.' };
        }
        return { success: true, expiresAt: completeJson.expires_at ?? expiresAt };
      }
    }
  } catch {
    // Se intenta el camino de respaldo (sólo para archivos chicos).
  }

  return legacyUpload({ email, docType, role, file: prepared, expiresAt });
}
