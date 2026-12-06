export type LiveSignal = {
  online: boolean;
  updated_at: string | null;
};

export function isStaleSignal(user: LiveSignal, now = Date.now()): boolean {
  if (!user.online) return false;
  if (!user.updated_at) return true;
  const timestamp = new Date(user.updated_at).getTime();
  return !Number.isFinite(timestamp) || now - timestamp > 10 * 60 * 1000;
}
