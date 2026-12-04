import { NextResponse } from 'next/server';
import { isCronAuthorized } from '@/lib/cronAuth';
import { syncExpiredDocumentVerifications } from '@/lib/documentVerificationSync';
import { cleanupOrphanedDocumentUploads } from '@/lib/documentUploads';

export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * Cron diario de documentos:
 *  - recalcula verificaciones de documentos vencidos;
 *  - limpia archivos huérfanos de subidas directas abandonadas.
 */
export async function GET(req: Request) {
  if (!isCronAuthorized(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const [verificationResult, uploadCleanupResult] = await Promise.allSettled([
    syncExpiredDocumentVerifications(),
    cleanupOrphanedDocumentUploads(),
  ]);

  const verification = verificationResult.status === 'fulfilled'
    ? verificationResult.value
    : { error: String(verificationResult.reason) };
  const uploads = uploadCleanupResult.status === 'fulfilled'
    ? uploadCleanupResult.value
    : { error: String(uploadCleanupResult.reason) };

  const verificationErrors = verificationResult.status === 'fulfilled' ? verificationResult.value.errors : 1;
  const uploadErrors = uploadCleanupResult.status === 'fulfilled' ? uploadCleanupResult.value.errors : 1;
  const hasErrors = verificationErrors > 0 || uploadErrors > 0;
  if (hasErrors) {
    console.error('[cron/document-maintenance] Error:', { verification, uploads });
  } else {
    console.log('[cron/document-maintenance] Completado:', { verification, uploads });
  }

  return NextResponse.json(
    { ok: !hasErrors, verification, uploads, executed_at: new Date().toISOString() },
    { status: hasErrors ? 500 : 200 },
  );
}
