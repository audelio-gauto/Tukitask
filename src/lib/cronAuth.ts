/**
 * Autorización compartida para los Vercel Cron Jobs.
 * Vercel envía `Authorization: Bearer <CRON_SECRET>`.
 * Sin secreto configurado sólo se permite en desarrollo local.
 */
export function isCronAuthorized(req: Request): boolean {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return process.env.NODE_ENV === 'development';
  }
  return req.headers.get('authorization') === `Bearer ${cronSecret}`;
}
