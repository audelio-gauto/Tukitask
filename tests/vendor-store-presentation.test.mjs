import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';

const source = await readFile(new URL('../src/app/tienda/storePresentation.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

function helpers(fetch = () => { throw new Error('unexpected fetch'); }) {
  const exports = {};
  vm.runInNewContext(code, { exports, fetch, URLSearchParams, console });
  return exports;
}

test('categorías corresponden al catálogo publicado y agrupan nombres equivalentes', () => {
  const { storeCategories, storeCategoryKey, storeCategoryLabel } = helpers();
  const labels = { electronica: 'Electrónica', zapatos: 'Calzado' };
  const categories = storeCategories([
    { category: 'electronica' }, { category: 'Electrónica' },
    { category: 'zapatos' }, { category: '' },
  ], labels);
  assert.deepEqual(Array.from(categories), ['electronica', 'zapatos']);
  assert.equal(storeCategoryKey('electronica', labels), storeCategoryKey('Electrónica', labels));
  assert.equal(storeCategoryLabel('zapatos', labels), 'Calzado');
  assert.equal(storeCategoryLabel('otro-rubro'), 'Otro rubro');
});

test('títulos y orden antiguos se presentan sin inventar un ranking', () => {
  const { recentProductsTitle, storeSectionOrder } = helpers();
  assert.equal(recentProductsTitle('🔥 Productos más vendidos'), 'Productos recientes');
  assert.equal(recentProductsTitle('Más vendidos'), 'Productos recientes');
  assert.equal(recentProductsTitle('Novedades de temporada'), 'Novedades de temporada');
  assert.deepEqual(Array.from(storeSectionOrder(['products', 'products', 'desconocido', 'hero'])), [
    'products', 'hero', 'infoBar', 'about', 'categories', 'masVendidos',
  ]);
});

test('guardar la plantilla conserva los ajustes compartidos más recientes', () => {
  const { mergeStoreTemplate } = helpers();
  const current = { deliveryCities: [{ city: 'Asunción', shipping_price: 15000 }], commissionToDriver: true, storeName: 'Anterior' };
  const form = { storeName: 'Nueva', deliveryCities: [{ city: 'Ciudad antigua' }] };
  const result = mergeStoreTemplate(current, form, ['storeName']);
  assert.equal(result.storeName, 'Nueva');
  assert.deepEqual(result.deliveryCities, current.deliveryCities);
  assert.equal(result.commissionToDriver, true);
});

test('carga todas las páginas y propaga fallos o respuestas inválidas', async () => {
  const calls = [];
  const { loadStoreProducts } = helpers(async url => {
    calls.push(url);
    const page = Number(new URL(url, 'https://example.test').searchParams.get('page'));
    return { ok: true, json: async () => ({
      products: [{ id: String(page), category: page === 1 ? 'ropa' : 'hogar' }],
      category_labels: { ropa: 'Ropa' },
      pagination: { totalPages: 2 },
    }) };
  });
  const result = await loadStoreProducts('vendor', new AbortController().signal);
  assert.equal(result.products.length, 2);
  assert.equal(result.categoryLabels.ropa, 'Ropa');
  assert.equal(calls.length, 2);

  const failed = helpers(async () => ({ ok: false }));
  await assert.rejects(failed.loadStoreProducts('vendor', new AbortController().signal), /No se pudieron cargar/);
  const malformed = helpers(async () => ({ ok: true, json: async () => ({ products: [] }) }));
  await assert.rejects(malformed.loadStoreProducts('vendor', new AbortController().signal), /inválida/);
});

test('la tienda muestra productos reales sin reseñas ni rankings inventados', async () => {
  const pageSource = await readFile(new URL('../src/app/tienda/[vendor_id]/page.tsx', import.meta.url), 'utf8');
  const pageCode = ts.transpileModule(pageSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const config = {
    storeName: 'Mi negocio', storeSlug: 'vendor', logoEmoji: '', whatsapp: '',
    heroTagline: 'Bienvenidos', heroDescription: '', heroGrad1: '#111111', heroGrad2: '#222222',
    accentColor: '#dddddd', accentText: '#000000', robotEnabled: false,
    categories: ['Todos', 'Categoría inventada'], masVendidosTitle: '🔥 Productos más vendidos',
    sectionOrder: ['products', 'hero'], showReviewsStrip: true, reviewsCount: '+127 clientes satisfechos',
  };
  const products = [
    { id: 'one', name: 'Producto uno', category: 'electronica', price: 100, floor_price: 50, stock: 2, negotiable: false },
    { id: 'two', name: 'Producto dos', category: 'Electrónica', price: 200, floor_price: 100, stock: 3, negotiable: true },
  ];
  const states = [config, false, false, 0, true, false, false, '', 'electronica', '', products, { electronica: 'Electrónica' }, false, false, 0];
  let stateIndex = 0;
  const element = (type, props) => ({ type, props: props ?? {} });
  const exports = {};
  vm.runInNewContext(pageCode, {
    exports, console,
    require(name) {
      if (name === 'react') return { useState: () => [states[stateIndex++], () => {}], useEffect() {} };
      if (name === 'react/jsx-runtime') return { jsx: element, jsxs: element, Fragment: 'fragment' };
      if (name === 'next/link') return { __esModule: true, default: 'link' };
      if (name === 'next/navigation') return { useParams: () => ({ vendor_id: 'vendor' }) };
      if (name === '@/lib/supabaseClient') return { supabase: {} };
      if (name === '../data') return { gs: value => `Gs. ${value}` };
      if (name === '../storePresentation') return helpers();
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  const nodes = [];
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    nodes.push(node);
    const children = node.props?.children;
    (Array.isArray(children) ? children : [children]).forEach(visit);
  }
  function text(node) {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node !== 'object') return String(node);
    const children = node.props?.children;
    return (Array.isArray(children) ? children : [children]).map(text).join('');
  }
  const tree = exports.default();
  visit(tree);
  const rendered = text(tree);
  assert.match(rendered, /Productos recientes/);
  assert.match(rendered, /Producto uno/);
  assert.match(rendered, /Producto dos/);
  assert.doesNotMatch(rendered, /clientes satisfechos|Categoría inventada|Productos más vendidos/);
  assert.equal(nodes.filter(node => node.props?.className?.startsWith('tnd-cat active')).length, 1);
  assert.equal(nodes.find(node => node.props?.id === 'store-products').props.style.order, 0);
});
