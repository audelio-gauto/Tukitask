import type { DbProduct } from '@/types/market';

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
