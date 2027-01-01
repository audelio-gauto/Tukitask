import type { DbProduct } from '@/types/market';

export const STORE_FONT_OPTIONS = [
  { name: 'Sistema', value: '', css: 'var(--font-manrope, system-ui), sans-serif', url: '', legacy: false },
  { name: 'Moderna', value: 'Arial', css: 'Arial, Helvetica, sans-serif', url: '', legacy: false },
  { name: 'Clásica', value: 'Georgia', css: 'Georgia, serif', url: '', legacy: false },
  { name: 'Editorial', value: 'Times New Roman', css: "'Times New Roman', Times, serif", url: '', legacy: false },
  { name: 'Poppins', value: 'Poppins', css: "'Poppins', sans-serif", url: 'https://fonts.googleapis.com/css2?family=Poppins:wght@400;600;700;900&display=swap', legacy: true },
  { name: 'Montserrat', value: 'Montserrat', css: "'Montserrat', sans-serif", url: 'https://fonts.googleapis.com/css2?family=Montserrat:wght@400;600;700;900&display=swap', legacy: true },
  { name: 'Playfair', value: 'Playfair Display', css: "'Playfair Display', serif", url: 'https://fonts.googleapis.com/css2?family=Playfair+Display:wght@400;700;900&display=swap', legacy: true },
  { name: 'Oswald', value: 'Oswald', css: "'Oswald', sans-serif", url: 'https://fonts.googleapis.com/css2?family=Oswald:wght@400;500;600;700&display=swap', legacy: true },
  { name: 'Lato', value: 'Lato', css: "'Lato', sans-serif", url: 'https://fonts.googleapis.com/css2?family=Lato:wght@400;700;900&display=swap', legacy: true },
];

export const STORE_SECTION_ORDER = ['hero', 'infoBar', 'about', 'categories', 'masVendidos', 'products'];

export function storeSectionOrder(order?: string[]): string[] {
  const allowed = new Set(STORE_SECTION_ORDER);
  const valid = Array.isArray(order) ? order.filter((id, index) => allowed.has(id) && order.indexOf(id) === index) : [];
  return [...valid, ...STORE_SECTION_ORDER.filter(id => !valid.includes(id))];
}

export function storeCategoryLabel(category: string | null | undefined, labels: Record<string, string> = {}): string {
  if (!category?.trim()) return 'Sin categoría';
  const known: Record<string, string> = {
    electronica: 'Electrónica',
    ropa: 'Ropa y moda',
    hogar: 'Hogar',
    alimentos: 'Alimentos',
    libros: 'Libros',
    deportes: 'Deportes',
    juguetes: 'Juguetes',
    salud: 'Salud y belleza',
    servicios: 'Servicios',
    otros: 'Otros',
  };
  const label = labels[category] || known[category.toLowerCase()] || category.replace(/[-_]+/g, ' ');
  return label.charAt(0).toLocaleUpperCase() + label.slice(1);
}

export function recentProductsTitle(title?: string): string {
  const value = title?.trim();
  if (!value || /^(🔥\s*)?(productos\s+)?m[aá]s vendidos$/i.test(value)) return 'Productos recientes';
  return value;
}

export function featuredStoreProducts<T extends { id: string }>(products: T[], selectedIds?: string[]): T[] {
  if (!Array.isArray(selectedIds)) return products.slice(0, 4);
  const byId = new Map(products.map(product => [product.id, product]));
  return Array.from(new Set(selectedIds)).slice(0, 4).flatMap(id => {
    const product = byId.get(id);
    return product ? [product] : [];
  });
}

export function contrastRatio(first: string, second: string): number | null {
  const luminance = (color: string) => {
    const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color);
    if (!match) return null;
    const hex = match[1].length === 3 ? [...match[1]].map(char => char + char).join('') : match[1];
    const channels = [0, 2, 4].map(index => {
      const value = parseInt(hex.slice(index, index + 2), 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  };
  const a = luminance(first);
  const b = luminance(second);
  return a === null || b === null ? null : (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export function storeCategoryKey(category: string | null | undefined, labels: Record<string, string> = {}): string {
  return storeCategoryLabel(category, labels).normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
}

export function storeCategories(products: { category: string | null | undefined }[], labels: Record<string, string> = {}): string[] {
  const categories = new Map<string, string>();
  for (const product of products) {
    const category = product.category?.trim();
    if (!category) continue;
    const key = storeCategoryKey(category, labels);
    if (!categories.has(key)) categories.set(key, category);
  }
  return Array.from(categories.values());
}

export function mergeStoreTemplate<T extends object>(current: Record<string, unknown>, template: T, keys: (keyof T)[]): Record<string, unknown> {
  return { ...current, ...Object.fromEntries(keys.map(key => [key, template[key]])) };
}

export async function loadStoreProducts(vendorId: string, signal: AbortSignal): Promise<{
  products: DbProduct[];
  categoryLabels: Record<string, string>;
}> {
  const products: DbProduct[] = [];
  let categoryLabels: Record<string, string> = {};
  let page = 1;
  let totalPages = 1;
  do {
    const response = await fetch(`/api/tienda/products?vendor_id=${encodeURIComponent(vendorId)}&limit=100&page=${page}${page === 1 ? '&include_categories=1' : ''}`, { signal });
    if (!response.ok) throw new Error('No se pudieron cargar los productos.');
    const data = await response.json();
    if (!Array.isArray(data.products) || !Number.isInteger(data.pagination?.totalPages) || data.pagination.totalPages < 0) {
      throw new Error('Respuesta de productos inválida.');
    }
    products.push(...data.products);
    if (page === 1) categoryLabels = data.category_labels ?? {};
    totalPages = data.pagination.totalPages;
    page += 1;
  } while (page <= totalPages);
  return { products, categoryLabels };
}
