'use client';

import { defaultCatalogFilters, type CatalogFiltersValue } from '@/lib/catalog-filters';

export default function CatalogFilters({ value, onChange }: {
  value: CatalogFiltersValue;
  onChange: (value: CatalogFiltersValue) => void;
}) {
  const active = value.minPrice !== '' || value.maxPrice !== '' || value.inStock || value.sort !== 'newest';
  return (
    <div className="tnd-catalog-filters" aria-label="Filtros de productos">
      <label>Precio mínimo
        <input type="number" min="0" step="1" inputMode="numeric" placeholder="Gs. 0" value={value.minPrice}
          onChange={e => onChange({ ...value, minPrice: e.target.value })} />
      </label>
      <label>Precio máximo
        <input type="number" min="0" step="1" inputMode="numeric" placeholder="Sin límite" value={value.maxPrice}
          onChange={e => onChange({ ...value, maxPrice: e.target.value })} />
      </label>
      <label>Ordenar
        <select value={value.sort} onChange={e => onChange({ ...value, sort: e.target.value as CatalogFiltersValue['sort'] })}>
          <option value="newest">Más recientes</option>
          <option value="price_asc">Menor precio</option>
          <option value="price_desc">Mayor precio</option>
        </select>
      </label>
      <label className="tnd-catalog-stock">
        <input type="checkbox" checked={value.inStock} onChange={e => onChange({ ...value, inStock: e.target.checked })} />
        Solo disponibles
      </label>
      {active && <button type="button" className="tnd-catalog-clear" onClick={() => onChange(defaultCatalogFilters)}>Limpiar filtros</button>}
    </div>
  );
}
