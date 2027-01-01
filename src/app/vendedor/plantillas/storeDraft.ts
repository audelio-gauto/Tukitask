type DraftEntry = { key: string; value?: unknown; unset?: boolean };

const numberKeys = new Set(['heroTitleFontSize', 'heroDescFontSize', 'btnRadius']);
const booleanKeys = new Set(['robotEnabled', 'showReviewsStrip', 'showHeroSearch', 'showInfoBar', 'showMasVendidos', 'showStats', 'showWhatsApp', 'showBreadcrumb', 'showAbout', 'showStoreChip', 'showBusinessHours', 'showStoreLocation']);
const arrayKeys = new Set(['categories', 'reviewsAvatars', 'sectionOrder', 'heroBlockOrder', 'featuredProductIds']);
const alignmentKeys = new Set(['sectionAlignment', 'heroBlockAlignment']);
const unsettableKeys = new Set(['logoImage', 'heroCoverImage', 'featuredProductIds']);

function isValidValue(key: string, value: unknown): boolean {
  if (numberKeys.has(key)) return typeof value === 'number' && Number.isFinite(value);
  if (booleanKeys.has(key)) return typeof value === 'boolean';
  if (arrayKeys.has(key)) return Array.isArray(value) && value.every(item => typeof item === 'string');
  if (alignmentKeys.has(key)) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      && Object.values(value).every(item => item === 'left' || item === 'center' || item === 'right');
  }
  return typeof value === 'string';
}

export function serializeStoreDraft<T extends object>(config: T, keys: Iterable<keyof T>): string {
  const entries: DraftEntry[] = Array.from(keys, key => {
    const value = config[key];
    return value === undefined ? { key: String(key), unset: true } : { key: String(key), value };
  });
  return JSON.stringify(entries);
}

export function restoreStoreDraft<T extends object>(
  raw: string,
  allowedKeys: readonly (keyof T)[],
): { values: Partial<T>; keys: (keyof T)[] } {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error('Borrador inválido');
  const allowed = new Set<string>(allowedKeys.map(String));
  const values: Record<string, unknown> = {};
  const keys: (keyof T)[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object' || typeof entry.key !== 'string' || !allowed.has(entry.key)
      || (entry.unset === true && !unsettableKeys.has(entry.key))
      || (entry.unset !== true && (!Object.prototype.hasOwnProperty.call(entry, 'value') || !isValidValue(entry.key, entry.value)))) {
      throw new Error('Borrador inválido');
    }
    values[entry.key] = entry.unset === true ? undefined : entry.value;
    keys.push(entry.key as keyof T);
  }
  return { values: values as Partial<T>, keys };
}
