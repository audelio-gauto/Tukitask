import { sbAdmin } from './apiAuth';
import type { DocRole } from './documentPolicy';
import { isMissingRelationOrFunction } from './supabaseErrors';

const BUCKET = 'driver-documents';
const DEFAULT_MAX_AGE_HOURS = 24;
const DEFAULT_BATCH_SIZE = 200;

/**
 * Registra una URL firmada emitida. Si el usuario nunca completa la subida,
 * el cron puede borrar el archivo huérfano usando este registro.
 */
export async function recordUploadIntent(params: {
  path: string;
  email: string;
  role: DocRole;
  docType: string;
}): Promise<void> {
  const { error } = await sbAdmin()
    .from('document_upload_intents')
    .upsert({
      path: params.path,
      driver_email: params.email,
      role: params.role,
      doc_type: params.docType,
      created_at: new Date().toISOString(),
    }, { onConflict: 'path' });
  if (error) throw error;
}

/** Marca una subida directa como completada. */
export async function clearUploadIntent(path: string | null | undefined): Promise<void> {
  if (!path) return;
  const { error } = await sbAdmin()
    .from('document_upload_intents')
    .delete()
    .eq('path', path);
  if (error && !isMissingRelationOrFunction(error)) throw error;
}

export interface OrphanCleanupSummary {
  skipped: boolean;
  reason?: string;
  intents_found: number;
  files_deleted: number;
  intents_deleted: number;
  live_intents_cleared: number;
  errors: number;
}

/**
 * Borra archivos de subidas directas abandonadas. Antes de eliminar cada
 * archivo verifica que ninguna fila de driver_documents lo esté usando, para
 * no romper documentos válidos si el intent no se limpió a tiempo.
 */
export async function cleanupOrphanedDocumentUploads(options?: {
  maxAgeHours?: number;
  limit?: number;
}): Promise<OrphanCleanupSummary> {
  const maxAgeHours = Math.max(1, options?.maxAgeHours ?? DEFAULT_MAX_AGE_HOURS);
  const limit = Math.min(500, Math.max(1, options?.limit ?? DEFAULT_BATCH_SIZE));
  const cutoff = new Date(Date.now() - maxAgeHours * 60 * 60 * 1000).toISOString();
  const summary: OrphanCleanupSummary = {
    skipped: false,
    intents_found: 0,
    files_deleted: 0,
    intents_deleted: 0,
    live_intents_cleared: 0,
    errors: 0,
  };

  const { data: intents, error: intentsError } = await sbAdmin()
    .from('document_upload_intents')
    .select('path')
    .lt('created_at', cutoff)
    .order('created_at', { ascending: true })
    .limit(limit);

  if (intentsError) {
    if (isMissingRelationOrFunction(intentsError)) {
      return { ...summary, skipped: true, reason: 'migration_pending' };
    }
    return { ...summary, skipped: true, reason: 'intent_query_failed', errors: 1 };
  }

  const paths = [...new Set(
    ((intents || []) as { path?: string }[])
      .map(row => String(row.path || ''))
      .filter(Boolean),
  )];
  summary.intents_found = paths.length;
  if (paths.length === 0) return summary;

  // Nunca borrar un archivo que ya fue registrado en la base. Se consulta en
  // lotes para no exceder el largo máximo de URL de PostgREST.
  const livePaths = new Set<string>();
  for (let i = 0; i < paths.length; i += 100) {
    const chunk = paths.slice(i, i + 100);
    const { data: liveRows, error: liveError } = await sbAdmin()
      .from('driver_documents')
      .select('file_path')
      .in('file_path', chunk);

    if (liveError) {
      return { ...summary, skipped: true, reason: 'live_check_failed', errors: 1 };
    }

    for (const row of (liveRows || []) as { file_path?: string | null }[]) {
      const value = String(row.file_path || '');
      if (value) livePaths.add(value);
    }
  }

  const orphanPaths = paths.filter(path => !livePaths.has(path));
  const liveIntentPaths = paths.filter(path => livePaths.has(path));

  if (orphanPaths.length > 0) {
    for (let i = 0; i < orphanPaths.length; i += 100) {
      const chunk = orphanPaths.slice(i, i + 100);
      const { error: removeError } = await sbAdmin()
        .storage
        .from(BUCKET)
        .remove(chunk);
      if (removeError) {
        summary.errors += 1;
      } else {
        summary.files_deleted += chunk.length;
      }
    }
  }

  const pathsToClear = summary.errors > 0 ? liveIntentPaths : paths;
  if (pathsToClear.length > 0) {
    for (let i = 0; i < pathsToClear.length; i += 100) {
      const chunk = pathsToClear.slice(i, i + 100);
      const { error: deleteError } = await sbAdmin()
        .from('document_upload_intents')
        .delete()
        .in('path', chunk);
      if (deleteError) {
        summary.errors += 1;
      } else {
        summary.intents_deleted += chunk.length;
        summary.live_intents_cleared += chunk.filter(path => livePaths.has(path)).length;
      }
    }
  }

  return summary;
}
