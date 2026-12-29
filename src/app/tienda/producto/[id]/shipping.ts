import { normalizeCityName } from '../../data';

export type ShippingCity = {
  city: string;
  shippingPrice: number | null;
  freeShipping: boolean;
  deliveryDays: number | null;
};

export type ShippingState = { vendorId: string } & (
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'unconfigured' }
  | { status: 'ready'; cities: ShippingCity[] }
);

function validNumber(value: unknown): number | null {
  if ((typeof value !== 'number' && typeof value !== 'string') || String(value).trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

export function getShippingCities(raw: unknown): ShippingCity[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const entry = item as Record<string, unknown>;
    const city = typeof entry.city === 'string' ? entry.city.trim() : '';
    if (!city) return [];
    const days = validNumber(entry.delivery_days);
    return [{
      city,
      shippingPrice: validNumber(entry.shipping_price),
      freeShipping: entry.free_shipping === true,
      deliveryDays: days !== null && days > 0 ? days : null,
    }];
  });
}

export function findShippingCities(cities: ShippingCity[], query: string): ShippingCity[] {
  const normalized = normalizeCityName(query);
  return normalized ? cities.filter(city => normalizeCityName(city.city).includes(normalized)) : cities;
}
