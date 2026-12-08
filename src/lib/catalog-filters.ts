export type CatalogFiltersValue = {
  minPrice: string;
  maxPrice: string;
  inStock: boolean;
  sort: 'newest' | 'price_asc' | 'price_desc';
};

export const defaultCatalogFilters: CatalogFiltersValue = {
  minPrice: '',
  maxPrice: '',
  inStock: false,
  sort: 'newest',
};

export function appendCatalogFilters(params: URLSearchParams, filters: CatalogFiltersValue) {
  if (filters.minPrice !== '') params.set('min_price', filters.minPrice);
  if (filters.maxPrice !== '') params.set('max_price', filters.maxPrice);
  if (filters.inStock) params.set('in_stock', '1');
  if (filters.sort !== 'newest') params.set('sort', filters.sort);
}

export function parseCatalogFilters(params: URLSearchParams) {
  const minParam = params.get('min_price');
  const maxParam = params.get('max_price');
  const minPrice = minParam === null ? null : Number(minParam);
  const maxPrice = maxParam === null ? null : Number(maxParam);
  if ((minPrice !== null && (!minParam?.trim() || !Number.isFinite(minPrice) || minPrice < 0)) ||
      (maxPrice !== null && (!maxParam?.trim() || !Number.isFinite(maxPrice) || maxPrice < 0))) {
    return { error: 'Precio inválido' } as const;
  }
  const sort = params.get('sort') ?? 'newest';
  if (sort !== 'newest' && sort !== 'price_asc' && sort !== 'price_desc') {
    return { error: 'Orden inválido' } as const;
  }
  return { minPrice, maxPrice, sort, inStock: params.get('in_stock') === '1' } as const;
}
