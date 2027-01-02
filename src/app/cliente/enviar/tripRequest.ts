import type { DriverLookupStatus } from './vehicleAvailability';

type TripRequestIssue =
  | { kind: 'pickup'; message: string }
  | { kind: 'stop'; message: string; index: number }
  | { kind: 'availability'; message: string; retry: boolean }
  | { kind: 'offer'; message: string }
  | { kind: 'note'; message: string };

export function tripRequestIssue(input: {
  pickupAddress: string;
  hasPickupCoordinates: boolean;
  pickupLoading: boolean;
  stops: ReadonlyArray<{ address: string }>;
  availability: { available: boolean; label: string };
  lookupStatus: DriverLookupStatus;
  offerPrice: number;
  noteLength: number;
  noteMaxLength: number;
}): TripRequestIssue | null {
  if (!input.pickupAddress.trim() || !input.hasPickupCoordinates) {
    return {
      kind: 'pickup',
      message: input.pickupLoading ? 'Detectando tu ubicación…' : 'Elegí un punto de partida para buscar conductores.',
    };
  }
  const missingStop = input.stops.findIndex(stop => !stop.address.trim());
  if (missingStop >= 0 || input.stops.length === 0) {
    const index = Math.max(0, missingStop);
    return {
      kind: 'stop',
      index,
      message: input.stops.length > 1 ? `Elegí la dirección de la parada ${index + 1}.` : 'Elegí un destino para tu viaje.',
    };
  }
  if (!input.availability.available) {
    return {
      kind: 'availability',
      message: input.lookupStatus === 'ready'
        ? 'No hay conductores disponibles para este móvil por ahora.'
        : input.availability.label,
      retry: input.lookupStatus !== 'loading',
    };
  }
  if (!Number.isFinite(input.offerPrice) || input.offerPrice <= 0) {
    return { kind: 'offer', message: 'Ingresá una oferta mayor a 0 Gs.' };
  }
  if (input.noteLength > input.noteMaxLength) {
    return { kind: 'note', message: 'El mensaje al conductor supera el límite permitido.' };
  }
  return null;
}
