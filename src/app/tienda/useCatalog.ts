'use client';

import { useCallback, useEffect, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import type { DbProduct } from '@/types/market';

export type CatalogSort = 'recent' | 'price_asc' | 'price_desc';
export type CatalogFilters = {
  category: string;
  minPrice: string;
  maxPrice: string;
  inStock: boolean;
  sort: CatalogSort;
};

export const CATALOG_PAGE_SIZE = 24;

export function useCatalog() {
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const q = (searchParams.get('q') ?? '').trim();
  const category = searchParams.get('category') || 'Todos';
  const minPrice = searchParams.get('min_price') || '';
  const maxPrice = searchParams.get('max_price') || '';
  const inStock = searchParams.get('in_stock') === '1';
  const sortParam = searchParams.get('sort');
  const sort: CatalogSort = sortParam === 'price_asc' || sortParam === 'price_desc' ? sortParam : 'recent';
  const pageParam = Number(searchParams.get('page') || '1');
  const page = Number.isSafeInteger(pageParam) && pageParam > 0 && pageParam <= 100000 ? pageParam : 1;
  const filters = { category, minPrice, maxPrice, inStock, sort };
  const [retry, setRetry] = useState(0);
  const requestKey = JSON.stringify([q, category, minPrice, maxPrice, inStock, sort, page, retry]);
  const [result, setResult] = useState<{ key: string; products: DbProduct[]; categories: string[]; total: number; error: boolean }>({
    key: '', products: [], categories: [], total: 0, error: false,
  });
  const loading = result.key !== requestKey;

  const update = useCallback((values: Record<string, string | null>) => {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(values)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [pathname, router, searchParams]);

  const applyFilters = useCallback((next: CatalogFilters) => update({
    category: next.category === 'Todos' ? null : next.category,
    min_price: next.minPrice || null,
    max_price: next.maxPrice || null,
    in_stock: next.inStock ? '1' : null,
    sort: next.sort === 'recent' ? null : next.sort,
    page: null,
  }), [update]);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ limit: String(CATALOG_PAGE_SIZE), page: String(page), include_categories: '1' });
    if (q) params.set('q', q);
    if (category !== 'Todos') params.set('category', category);
    if (minPrice) params.set('min_price', minPrice);
    if (maxPrice) params.set('max_price', maxPrice);
    if (inStock) params.set('in_stock', '1');
    if (sort !== 'recent') params.set('sort', sort);
    fetch(`/api/tienda/products?${params}`, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then(data => {
        if (controller.signal.aborted) return;
        setResult({ key: requestKey, products: data.products ?? [], categories: data.categories ?? [], total: data.pagination?.total ?? 0, error: false });
      })
      .catch(err => {
        if (controller.signal.aborted) return;
        console.error('[tienda] No se pudo cargar el catálogo:', err);
        setResult(previous => ({ ...previous, key: requestKey, products: [], total: 0, error: true }));
      });
    return () => controller.abort();
  }, [q, category, minPrice, maxPrice, inStock, sort, page, requestKey]);

  return {
    q, filters, page, products: result.products, categories: result.categories, total: result.total, loading, error: !loading && result.error,
    applyFilters,
    setPage: (next: number) => update({ page: next > 1 ? String(next) : null }),
    clearSearch: () => update({ q: null, page: null }),
    retry: () => setRetry(value => value + 1),
  };
}
