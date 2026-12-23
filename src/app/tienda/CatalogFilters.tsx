'use client';

import { useId, useRef, useState } from 'react';
import { CATALOG_PAGE_SIZE, type CatalogFilters as Filters, type CatalogSort } from './useCatalog';

type Props = {
  filters: Filters;
  categories: string[];
  onApply: (filters: Filters) => void;
};

const EMPTY: Filters = { category: 'Todos', minPrice: '', maxPrice: '', inStock: false, sort: 'recent' };

function FilterForm({ filters, categories, onApply, onClose }: Props & { onClose?: () => void }) {
  const id = useId();
  const [draft, setDraft] = useState(filters);
  const [error, setError] = useState('');
  const options = Array.from(new Set(['Todos', ...categories, filters.category])).filter(Boolean);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const valid = (value: string) => !value || /^\d{1,12}(?:\.\d{1,2})?$/.test(value);
    if (!valid(draft.minPrice) || !valid(draft.maxPrice)
      || (draft.minPrice !== '' && draft.maxPrice !== '' && Number(draft.minPrice) > Number(draft.maxPrice))) {
      setError('Ingresá precios válidos en guaraníes. El mínimo no puede superar al máximo.');
      return;
    }
    setError('');
    onApply(draft);
    onClose?.();
  };

  return (
    <form className="tnd-filter-form" onSubmit={submit}>
      <label htmlFor={`${id}-category`}>Categoría</label>
      <select id={`${id}-category`} value={draft.category} onChange={e => setDraft({ ...draft, category: e.target.value })}>
        {options.map(category => <option key={category} value={category}>{category}</option>)}
      </select>
      <fieldset>
        <legend>Precio en Gs.</legend>
        <div className="tnd-filter-prices">
          <label htmlFor={`${id}-min`}>Mínimo
            <input id={`${id}-min`} type="text" inputMode="decimal" placeholder="Desde" value={draft.minPrice} onChange={e => setDraft({ ...draft, minPrice: e.target.value })} />
          </label>
          <label htmlFor={`${id}-max`}>Máximo
            <input id={`${id}-max`} type="text" inputMode="decimal" placeholder="Hasta" value={draft.maxPrice} onChange={e => setDraft({ ...draft, maxPrice: e.target.value })} />
          </label>
        </div>
      </fieldset>
      <label className="tnd-filter-check">
        <input type="checkbox" checked={draft.inStock} onChange={e => setDraft({ ...draft, inStock: e.target.checked })} />
        Solo productos con stock
      </label>
      {error && <p className="tnd-filter-error" role="alert">{error}</p>}
      <div className="tnd-filter-actions">
        <button type="submit" className="tnd-filter-apply">Ver resultados</button>
        <button type="button" className="tnd-filter-clear" onClick={() => { setDraft({ ...EMPTY, sort: filters.sort }); setError(''); onApply({ ...EMPTY, sort: filters.sort }); onClose?.(); }}>Limpiar filtros</button>
      </div>
    </form>
  );
}

export function CatalogFilterBar({ filters, categories, onApply }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const count = Number(filters.category !== 'Todos') + Number(Boolean(filters.minPrice || filters.maxPrice)) + Number(filters.inStock);
  return (
    <>
      <div className="tnd-filter-bar">
        <button type="button" className="tnd-filter-open" onClick={() => { setOpen(true); dialogRef.current?.showModal(); }}>
          Filtrar{count > 0 ? ` (${count})` : ''}
        </button>
        <label className="tnd-filter-sort">Ordenar
          <select value={filters.sort} onChange={e => onApply({ ...filters, sort: e.target.value as CatalogSort })}>
            <option value="recent">Más recientes</option>
            <option value="price_asc">Menor precio</option>
            <option value="price_desc">Mayor precio</option>
          </select>
        </label>
      </div>
      {count > 0 && (
        <div className="tnd-filter-chips" aria-label="Filtros activos">
          {filters.category !== 'Todos' && <button type="button" onClick={() => onApply({ ...filters, category: 'Todos' })}>Categoría: {filters.category} ×</button>}
          {(filters.minPrice || filters.maxPrice) && <button type="button" onClick={() => onApply({ ...filters, minPrice: '', maxPrice: '' })}>Precio: {filters.minPrice || '0'} – {filters.maxPrice || 'sin máximo'} Gs. ×</button>}
          {filters.inStock && <button type="button" onClick={() => onApply({ ...filters, inStock: false })}>Con stock ×</button>}
          <button type="button" onClick={() => onApply({ ...EMPTY, sort: filters.sort })}>Limpiar filtros</button>
        </div>
      )}
      <dialog ref={dialogRef} className="tnd-filter-dialog" aria-labelledby="catalog-filter-title" onClose={() => setOpen(false)}>
        <div className="tnd-filter-heading">
          <h2 id="catalog-filter-title">Filtros</h2>
          <button type="button" aria-label="Cerrar filtros" onClick={() => dialogRef.current?.close()}>×</button>
        </div>
        {open && <FilterForm key={JSON.stringify(filters)} filters={filters} categories={categories} onApply={onApply} onClose={() => dialogRef.current?.close()} />}
      </dialog>
    </>
  );
}

export function CatalogFilterSidebar(props: Props) {
  return <aside className="tnd-filter-sidebar" aria-label="Filtros de productos"><h2>Filtros</h2><FilterForm key={JSON.stringify(props.filters)} {...props} /></aside>;
}

export function CatalogPagination({ page, total, onPage }: { page: number; total: number; onPage: (page: number) => void }) {
  const pages = Math.ceil(total / CATALOG_PAGE_SIZE);
  if (pages <= 1 && page <= 1) return null;
  return (
    <nav className="tnd-catalog-pagination" aria-label="Paginación de productos">
      <button type="button" disabled={page <= 1} onClick={() => onPage(page - 1)}>Anterior</button>
      <span>Página {page} de {Math.max(1, pages)}</span>
      <button type="button" disabled={page >= pages} onClick={() => onPage(page + 1)}>Siguiente</button>
    </nav>
  );
}
