'use client';
import { useState, useEffect, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { gs } from '../data';
import { useCart } from '../cart-context';
import type { DbProduct } from '@/types/market';
import CatalogFilters from '../CatalogFilters';
import { appendCatalogFilters, defaultCatalogFilters, type CatalogFiltersValue } from '@/lib/catalog-filters';

/* ── Loader ──────────────────────────────────────────────── */
function Spinner() {
  return (
    <div className="tnd-buscar-loader" aria-label="Cargando resultados">
      <div className="tnd-buscar-spinner" />
    </div>
  );
}

/* ── Inner component (uses useSearchParams) ────────────────── */
function BuscarInner() {
  const searchParams  = useSearchParams();
  const router        = useRouter();
  const q             = (searchParams.get('q') ?? '').trim();
  const { addItem }   = useCart();
  const [cat, setCat] = useState('Todos');
  const [filters, setFilters] = useState<CatalogFiltersValue>(defaultCatalogFilters);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [categories, setCategories] = useState<string[]>([]);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [added, setAdded] = useState<Record<string, boolean>>({});

  const [dbProducts, setDbProducts] = useState<DbProduct[]>([]);
  const [loading, setLoading] = useState(true);

  /* Redirect if no query */
  useEffect(() => {
    if (!q) router.replace('/tienda');
  }, [q, router]);

  useEffect(() => {
    setPage(1);
    setCat('Todos');
  }, [q]);

  /* Fetch real products via API route (injection-safe, server-side) */
  useEffect(() => {
    if (!q) return;
    const controller = new AbortController();
    const run = async () => {
      setLoading(true);
      setError(false);
      const params = new URLSearchParams({ q, limit: '24', page: String(page), include_categories: '1' });
      if (cat !== 'Todos') params.set('category', cat);
      appendCatalogFilters(params, filters);
      try {
        const res = await fetch(
          `/api/tienda/products?${params}`,
          { signal: controller.signal },
        );
        if (!res.ok) throw new Error('No se pudieron cargar los resultados');
        const { products, pagination, categories: availableCategories } = await res.json();
        if (controller.signal.aborted) return;
        setDbProducts(products ?? []);
        setTotal(pagination.total);
        setCategories(availableCategories ?? []);
      } catch {
        if (!controller.signal.aborted) setError(true);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    run();
    return () => controller.abort();
  }, [q, cat, page, filters, retry]);

  /* Derive unique vendor store cards from product results (hidden — kept for future use) */
  const filteredProducts = dbProducts;

  const handleAdd = (productId: string) => {
    const p = dbProducts.find(x => x.id === productId);
    if (!p) return;
    addItem({ id: p.id, name: p.name, price: p.price, emoji: '📦', image: p.image, vendorName: p.vendor_email, vendorId: p.vendor_id, vendorEmail: p.vendor_email });
    setAdded(prev => ({ ...prev, [productId]: true }));
    setTimeout(() => setAdded(prev => ({ ...prev, [productId]: false })), 1400);
  };

  /* Available categories from results */
  const availableCats = ['Todos', ...Array.from(new Set([...categories, ...dbProducts.map(p => p.category).filter(Boolean)]))];
  const totalPages = Math.ceil(total / 24);

  if (!q) return null;

  return (
    <div className="tnd-buscar-page">

      {/* ── Breadcrumb ─────────────────────────────────────── */}
      <nav className="tnd-buscar-breadcrumb" aria-label="Navegación">
        <Link href="/tienda" className="tnd-buscar-bc-link">TukiMarket</Link>
        <span className="tnd-buscar-bc-sep">›</span>
        <span className="tnd-buscar-bc-cur">Resultados para &ldquo;{q}&rdquo;</span>
      </nav>

      {/* ── Result header ──────────────────────────────────── */}
      <div className="tnd-buscar-header">
        <h1 className="tnd-buscar-title">
          {!loading && !error && <><strong className="tnd-buscar-count">{total}</strong>
          &nbsp;resultado{total !== 1 ? 's' : ''} para&nbsp;</>}
          <em className="tnd-buscar-query">&ldquo;{q}&rdquo;</em>
        </h1>
      </div>

      {/* ── Category chips ─────────────────────────────────── */}
      {availableCats.length > 1 && (
        <div className="tnd-buscar-cats" role="group" aria-label="Filtrar por categoría">
          {availableCats.map(c => (
            <button
              key={c}
              className={`tnd-buscar-cat${cat === c ? ' tnd-buscar-cat--active' : ''}`}
              aria-pressed={cat === c}
              onClick={() => { setCat(c); setPage(1); }}
            >
              {c}
            </button>
          ))}
        </div>
      )}
      <CatalogFilters value={filters} onChange={next => { setFilters(next); setPage(1); }} />

      {/* ── Tiendas encontradas — oculto por decisión de producto ── */}

      {/* ── Products grid ──────────────────────────────────── */}
      {loading ? <Spinner /> : error ? (
        <div className="tnd-buscar-empty" role="alert">
          <h2 className="tnd-buscar-empty-title">No pudimos cargar los resultados</h2>
          <p className="tnd-buscar-empty-sub">Revisá tu conexión e intentá nuevamente.</p>
          <button type="button" className="tnd-catalog-clear" onClick={() => setRetry(value => value + 1)}>Reintentar</button>
        </div>
      ) : filteredProducts.length > 0 ? (
        <section className="tnd-buscar-section">
          <h2 className="tnd-buscar-section-title">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>
            Productos
          </h2>
          <div className="tnd-buscar-grid">
            {filteredProducts.map(p => {
              const isNegotiable = p.negotiable && p.floor_price < p.price * 0.92;
              const isAdded = added[p.id];
              return (
                <div key={p.id} className="tnd-buscar-product-card">
                  {isNegotiable && <span className="tnd-buscar-product-disc">🤝 Neg.</span>}
                  <Link href={`/tienda/producto/${p.id}`} className="tnd-buscar-product-img-link">
                    <div className="tnd-buscar-product-img">
                      {p.image
                        ? <img src={p.image} alt={p.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                        : <span>📦</span>
                      }
                    </div>
                  </Link>
                  <div className="tnd-buscar-product-body">
                    <p className="tnd-buscar-product-vendor">{p.vendor_email?.split('@')[0] || 'Tienda'}</p>
                    <Link href={`/tienda/producto/${p.id}`} className="tnd-buscar-product-name-link">
                      <h3 className="tnd-buscar-product-name">{p.name}</h3>
                    </Link>
                    {p.avg_rating != null && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 3, marginBottom: 4 }}>
                        {[1,2,3,4,5].map(s => (
                          <span key={s} style={{ color: s <= Math.round(p.avg_rating!) ? '#F5C518' : '#d1d5db', fontSize: '0.72rem', lineHeight: 1 }}>★</span>
                        ))}
                        <span style={{ fontSize: '0.68rem', color: '#64748b', marginLeft: 1 }}>{p.avg_rating.toFixed(1)}</span>
                        {(p.review_count ?? 0) > 0 && <span style={{ fontSize: '0.65rem', color: '#94a3b8' }}>({p.review_count})</span>}
                      </div>
                    )}
                    {!loading && !error && totalPages > 1 && (
                      <nav className="tnd-catalog-pagination" aria-label="Paginación de resultados">
                        <button type="button" disabled={page <= 1} onClick={() => setPage(current => current - 1)}>Anterior</button>
                        <span>Página {page} de {totalPages}</span>
                        <button type="button" disabled={page >= totalPages} onClick={() => setPage(current => current + 1)}>Siguiente</button>
                      </nav>
                    )}
                    <div className="tnd-buscar-product-prices">
                      <span className="tnd-buscar-product-price">{gs(p.price)}</span>
                      {isNegotiable && (
                        <span className="tnd-buscar-product-orig">Precio negociable</span>
                      )}
                    </div>
                    {p.stock <= 3 && p.stock > 0 && (
                      <p className="tnd-buscar-product-stock">¡Últimas {p.stock} unidades!</p>
                    )}
                    <button
                      className={`tnd-buscar-add-btn${isAdded ? ' tnd-buscar-add-btn--added' : ''}`}
                      onClick={() => handleAdd(p.id)}
                      disabled={p.stock === 0}
                    >
                      {isAdded ? '✓ Agregado' : p.stock === 0 ? 'Sin stock' : '+ Agregar'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : (
        /* ── Empty state ──────────────────────────────────── */
        <div className="tnd-buscar-empty">
          <div className="tnd-buscar-empty-icon">🔍</div>
          <h2 className="tnd-buscar-empty-title">Sin resultados para esta búsqueda y filtros</h2>
          <p className="tnd-buscar-empty-sub">
            Revisá la ortografía, probá otros términos o quitá los filtros.
          </p>
          <button type="button" className="tnd-catalog-clear" onClick={() => { setFilters(defaultCatalogFilters); setCat('Todos'); setPage(1); }}>Limpiar filtros y categoría</button>
          <Link href="/tienda" className="tnd-buscar-back-btn">
            ← Ver todo el catálogo
          </Link>
        </div>
      )}
    </div>
  );
}

/* ── Page export wrapped in Suspense ──────────────────────── */
export default function BuscarPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <BuscarInner />
    </Suspense>
  );
}
