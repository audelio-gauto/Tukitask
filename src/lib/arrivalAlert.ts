const BEFORE_PICKUP = new Set(['accepted', 'assigned', 'picking_up']);

export function conservativeArrivalDistance(distanceMeters: number, accuracyMeters: number | undefined): number | null {
  if (!Number.isFinite(distanceMeters) || distanceMeters < 0 || accuracyMeters == null
    || !Number.isFinite(accuracyMeters) || accuracyMeters < 0) return null;
  return distanceMeters + accuracyMeters;
}

export function nextArrivalAlert(
  currentKey: string | null,
  orderKey: string | null,
  status: string | null,
  distanceMeters: number | null,
): string | null {
  if (!orderKey || !status || !BEFORE_PICKUP.has(status)) return null;
  if (currentKey === orderKey) return currentKey;
  return distanceMeters !== null && Number.isFinite(distanceMeters) && distanceMeters <= 80
    ? orderKey
    : null;
}
