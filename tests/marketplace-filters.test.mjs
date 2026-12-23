import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';

const source = await readFile(new URL('../src/app/api/tienda/products/route.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;

function route(products) {
  const calls = [];
  const db = {
    from(table) {
      let rows = table === 'products' ? [...products] : [];
      let from = 0;
      let to = Infinity;
      const sorts = [];
      const builder = {
        select() { return this; },
        eq(key, value) { rows = rows.filter(row => row[key] === value); calls.push(['eq', key, value]); return this; },
        gte(key, value) { rows = rows.filter(row => row[key] >= value); calls.push(['gte', key, value]); return this; },
        lte(key, value) { rows = rows.filter(row => row[key] <= value); calls.push(['lte', key, value]); return this; },
        gt(key, value) { rows = rows.filter(row => row[key] > value); calls.push(['gt', key, value]); return this; },
        or(value) {
          const term = value.match(/name\.ilike\.%(.+?)%/)?.[1] ?? '';
          rows = rows.filter(row => [row.name, row.category, row.vendor_email].some(v => v?.toLowerCase().includes(term.toLowerCase())));
          return this;
        },
        ilike() { return this; },
        limit(n) { to = n - 1; return this; },
        order(key, { ascending }) { sorts.push([key, ascending]); calls.push(['order', key, ascending]); return this; },
        range(start, end) { from = start; to = end; calls.push(['range', start, end]); return this; },
        then(resolve, reject) {
          rows.sort((a, b) => {
            for (const [key, ascending] of sorts) {
              const comparison = a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0;
              if (comparison) return ascending ? comparison : -comparison;
            }
            return 0;
          });
          return Promise.resolve({ data: rows.slice(from, to + 1), count: rows.length, error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
    rpc: async () => ({ data: [], error: null }),
  };
  const exports = {};
  vm.runInNewContext(code, {
    exports, URL, console,
    require: name => ({
      'next/server': { NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200 }) } },
      '@/lib/apiAuth': { sbAdmin: () => db },
    })[name],
  });
  return { get: query => exports.GET({ url: `https://test.local/api/tienda/products?${query}` }), calls };
}

const products = Array.from({ length: 130 }, (_, i) => ({
  id: String(i).padStart(3, '0'), name: 'Producto', category: i % 2 ? 'Hogar' : 'Otros',
  vendor_email: 'vendor@test', status: i === 129 ? 'draft' : 'published',
  stock: i % 5 === 0 ? 0 : 1, price: i * 1000, created_at: String(i).padStart(3, '0'),
}));

test('filtering and sorting occur across the entire catalog before pagination', async () => {
  const api = route(products);
  const query = 'q=Producto&category=Hogar&min_price=30000&max_price=120000&in_stock=1&sort=price_asc&limit=5';
  const first = await api.get(`${query}&page=1`);
  const second = await api.get(`${query}&page=2`);
  const expected = products.filter(p => p.status === 'published' && p.category === 'Hogar' && p.price >= 30000 && p.price <= 120000 && p.stock > 0);
  assert.equal(first.status, 200);
  assert.equal(first.body.pagination.total, expected.length);
  assert.deepEqual(Array.from(first.body.products, p => p.id), expected.slice(0, 5).map(p => p.id));
  assert.deepEqual(Array.from(second.body.products, p => p.id), expected.slice(5, 10).map(p => p.id));
  assert.ok(api.calls.findIndex(c => c[0] === 'gte') < api.calls.findIndex(c => c[0] === 'range'));
});

test('default ordering remains newest first; price sorting has a stable id tie-breaker', async () => {
  const rows = [...products, { ...products[0], id: 'z-tie', price: 1000 }];
  const api = route(rows);
  const recent = await api.get('limit=2');
  assert.deepEqual(Array.from(recent.body.products, p => p.id), ['128', '127']);
  const cheap = await api.get('sort=price_asc&limit=3');
  assert.deepEqual(Array.from(cheap.body.products, p => p.id), ['000', 'z-tie', '001']);
  const expensive = await api.get('sort=price_desc&limit=2');
  assert.deepEqual(Array.from(expensive.body.products, p => p.id), ['128', '127']);
});

test('search paginates beyond 60 results and retains the search constraint', async () => {
  const api = route(products);
  const result = await api.get('q=Producto&limit=24&page=4');
  assert.equal(result.body.pagination.total, 129);
  assert.equal(result.body.products.length, 24);
  assert.equal(result.body.products[0].id, '056');
  const empty = await api.get('q=inexistente&limit=24');
  assert.equal(empty.body.pagination.total, 0);
  assert.equal(empty.body.products.length, 0);
});

test('rejects invalid price ranges, sort orders and stock values', async () => {
  const api = route(products);
  for (const query of ['min_price=-1', 'max_price=NaN', 'min_price=1e3', 'min_price=10&max_price=9', 'sort=other', 'in_stock=true']) {
    assert.equal((await api.get(query)).status, 400, query);
  }
  assert.equal(api.calls.length, 0);
});
