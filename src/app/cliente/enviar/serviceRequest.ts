import type { DriverLookupStatus } from './vehicleAvailability';

type ServiceRequestIssue =
  | { kind: 'pickup'; message: string }
  | { kind: 'stop'; message: string; index: number }
  | { kind: 'availability'; message: string; retry: boolean }
  | { kind: 'offer'; message: string }
  | { kind: 'shopping'; message: string }
  | { kind: 'sender'; message: string }
  | { kind: 'receiver'; message: string }
  | { kind: 'note'; message: string };

export function isValidContactPhone(phone: string): boolean {
  return !phone || /^(\+595|0)9\d{8}$/.test(phone.replace(/[\s\-()]/g, ''));
}

export function serviceRequestIssue(input: {
  orderType: 'viaje' | 'envio' | 'flete' | 'mandadito';
  pickupAddress: string;
  hasPickupCoordinates: boolean;
  pickupLoading: boolean;
  stops: ReadonlyArray<{ address: string; receiverPhone: string }>;
  availability: { available: boolean; label: string };
  lookupStatus: DriverLookupStatus;
  offerPrice: number;
  senderContact: string;
  senderPhone: string;
  shoppingList: string;
  noteLength: number;
  noteMaxLength: number;
}): ServiceRequestIssue | null {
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
      message: input.stops.length > 1
        ? `Elegí la dirección de la parada ${index + 1}.`
        : input.orderType === 'viaje' ? 'Elegí un destino para tu viaje.' : 'Elegí una dirección de entrega.',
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
  if (input.orderType === 'mandadito' && !input.shoppingList.trim()) {
    return { kind: 'shopping', message: 'Escribí qué debe comprar el mensajero.' };
  }
  if (input.orderType !== 'viaje' && (!input.senderContact.trim() || !input.senderPhone.trim())) {
    return { kind: 'sender', message: 'Completá el nombre y teléfono del remitente.' };
  }
  if (!isValidContactPhone(input.senderPhone)) {
    return {
      kind: 'sender',
      message: input.orderType === 'viaje'
        ? 'Revisá tu teléfono. Ej.: 0981 123456.'
        : 'Revisá el teléfono del remitente. Ej.: 0981 123456.',
    };
  }
  const invalidReceiver = input.stops.findIndex(stop => !isValidContactPhone(stop.receiverPhone));
  if (invalidReceiver >= 0) {
    return { kind: 'receiver', message: `Revisá el teléfono de quien recibe en la parada ${invalidReceiver + 1}.` };
  }
  if (input.noteLength > input.noteMaxLength) {
    return { kind: 'note', message: 'El mensaje al conductor supera el límite permitido.' };
  }
  return null;
}
