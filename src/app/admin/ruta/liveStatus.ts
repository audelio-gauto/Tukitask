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

export function needsRouteAttention(user: LiveSignal & { en_route: boolean }, now = Date.now()): boolean {
  return user.en_route && isStaleSignal(user, now);
}

export function isLiveDataStale(lastUpdated: number | null, now = Date.now()): boolean {
  return lastUpdated !== null && now - lastUpdated > 90 * 1000;
}
