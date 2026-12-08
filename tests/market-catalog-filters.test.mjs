import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';

const source = await readFile(new URL('../src/lib/catalog-filters.ts', import.meta.url), 'utf8');
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
const { appendCatalogFilters, defaultCatalogFilters, parseCatalogFilters } = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);

test('default filters preserve the existing newest-first catalog', () => {
  const params = new URLSearchParams();
  appendCatalogFilters(params, defaultCatalogFilters);
  assert.equal(params.toString(), '');
  assert.deepEqual(parseCatalogFilters(params), { minPrice: null, maxPrice: null, sort: 'newest', inStock: false });
});

test('price, stock and order filters survive a request round trip', () => {
  const params = new URLSearchParams();
  appendCatalogFilters(params, { minPrice: '0', maxPrice: '150000', inStock: true, sort: 'price_desc' });
  assert.deepEqual(parseCatalogFilters(params), { minPrice: 0, maxPrice: 150000, sort: 'price_desc', inStock: true });
});

test('invalid prices and ordering are rejected', () => {
  for (const query of ['min_price=-1', 'max_price=NaN', 'min_price=', 'max_price=Infinity']) {
    assert.deepEqual(parseCatalogFilters(new URLSearchParams(query)), { error: 'Precio inválido' });
  }
  assert.deepEqual(parseCatalogFilters(new URLSearchParams('sort=popular')), { error: 'Orden inválido' });
});

test('product API applies filters before server-side pagination', async () => {
  const operations = [];
  const query = {};
  for (const method of ['select', 'eq', 'order', 'gte', 'lte', 'gt']) {
    query[method] = (...args) => { operations.push([method, ...args]); return query; };
  }
  query.range = (...args) => {
    operations.push(['range', ...args]);
    return Promise.resolve({ data: [], count: 45, error: null });
  };
  const routeSource = await readFile(new URL('../src/app/api/tienda/products/route.ts', import.meta.url), 'utf8');
  const routeJs = ts.transpileModule(routeSource, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const exports = {};
  const modules = {
    'next/server': { NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200 }) } },
    '@/lib/apiAuth': { sbAdmin: () => ({ from: () => query }) },
    '@/lib/catalog-filters': { parseCatalogFilters },
  };
  vm.runInNewContext(routeJs, { exports, require: name => modules[name], URL, Promise });
  const response = await exports.GET(new Request('http://localhost/api/tienda/products?limit=24&page=2&min_price=100&max_price=500&in_stock=1&sort=price_asc'));
  assert.equal(response.body.pagination.total, 45);
  assert.equal(JSON.stringify(operations), JSON.stringify([
    ['select', 'id, vendor_id, vendor_email, name, category, price, floor_price, stock, image, short_description, negotiable', { count: 'exact' }],
    ['eq', 'status', 'published'],
    ['order', 'price', { ascending: true }],
    ['order', 'id', { ascending: false }],
    ['gte', 'price', 100],
    ['lte', 'price', 500],
    ['gt', 'stock', 0],
    ['range', 24, 47],
  ]));
});
