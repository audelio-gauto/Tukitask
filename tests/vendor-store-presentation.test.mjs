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

test('las fuentes nuevas son locales y las fuentes anteriores se conservan', () => {
  const { STORE_FONT_OPTIONS } = helpers();
  for (const name of ['Arial', 'Georgia', 'Times New Roman']) {
    const option = STORE_FONT_OPTIONS.find(font => font.value === name);
    assert.ok(option?.css);
    assert.equal(option.url, '');
  }
  assert.ok(STORE_FONT_OPTIONS.some(font => font.value === 'Poppins' && font.legacy));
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
    accentColor: '#dddddd', accentText: '#000000', robotEnabled: false, storeFont: 'Georgia',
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
    if (Array.isArray(node)) { node.forEach(visit); return; }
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
  assert.equal(tree.props.style.fontFamily, 'Georgia, serif');
  assert.match(rendered, /Productos recientes/);
  assert.match(rendered, /Producto uno/);
  assert.match(rendered, /Producto dos/);
  assert.doesNotMatch(rendered, /clientes satisfechos|Categoría inventada|Productos más vendidos/);
  assert.equal(nodes.filter(node => node.props?.className?.startsWith('tnd-cat active')).length, 1);
  assert.equal(nodes.find(node => node.props?.id === 'store-products').props.style.order, 0);
  const productCards = nodes.filter(node => node.type === 'link' && node.props.className === 'tnd-product-card');
  assert.deepEqual(productCards.map(card => card.props.href), ['/tienda/producto/one', '/tienda/producto/two']);
  assert.ok(productCards.every(card => !text(card).includes('Ver producto')));
});

test('el borrador conserva cambios y eliminación de imágenes sin incluir campos ajenos', async () => {
  const draftSource = await readFile(new URL('../src/app/vendedor/plantillas/storeDraft.ts', import.meta.url), 'utf8');
  const draftCode = ts.transpileModule(draftSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(draftCode, { exports });
  const config = { storeName: 'Mi negocio', logoImage: undefined, deliveryCities: ['privado'] };
  const raw = exports.serializeStoreDraft(config, ['storeName', 'logoImage']);
  const restored = exports.restoreStoreDraft(raw, ['storeName', 'logoImage']);
  assert.equal(restored.values.storeName, 'Mi negocio');
  assert.ok(Object.hasOwn(restored.values, 'logoImage'));
  assert.equal(restored.values.logoImage, undefined);
  assert.ok(!raw.includes('deliveryCities'));
  assert.throws(() => exports.restoreStoreDraft('[{"key":"deliveryCities","value":[]}]', ['storeName']), /inválido/);
  assert.throws(() => exports.restoreStoreDraft('[{"key":"storeName","value":42}]', ['storeName']), /inválido/);
  assert.throws(() => exports.restoreStoreDraft('[{"key":"storeName","unset":true}]', ['storeName']), /inválido/);
});

test('el editor muestra secciones, vista previa adaptable y protege cambios sin guardar', async () => {
  const editorSource = await readFile(new URL('../src/app/vendedor/plantillas/page.tsx', import.meta.url), 'utf8');
  const draftSource = await readFile(new URL('../src/app/vendedor/plantillas/storeDraft.ts', import.meta.url), 'utf8');
  const options = { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 };
  const draftExports = {};
  vm.runInNewContext(ts.transpileModule(draftSource, { compilerOptions: options }).outputText, { exports: draftExports });
  const editorCode = ts.transpileModule(`${editorSource}\nexport { MiniPreview };`, { compilerOptions: options }).outputText;
  const stateValues = [];
  const refs = [];
  const effects = [];
  let stateIndex = 0;
  let refIndex = 0;
  const listeners = {};
  const storage = new Map();
  class TestElement { closest() { return null; } }
  class TestAnchor extends TestElement {
    constructor(href, target = '') { super(); this.href = href; this.target = target; }
    closest(selector) { return selector === 'a[href]' ? this : null; }
    hasAttribute() { return false; }
  }
  const browser = {
    location: { origin: 'https://example.test', href: 'https://example.test/vendedor/plantillas', pathname: '/vendedor/plantillas', search: '' },
    confirm: () => false,
    addEventListener(name, callback) { listeners[name] = callback; },
    removeEventListener() {},
  };
  const document = {
    addEventListener(name, callback) { listeners[name] = callback; },
    removeEventListener() {},
  };
  const react = {
    useState(initial) {
      const index = stateIndex++;
      if (!(index in stateValues)) stateValues[index] = typeof initial === 'function' ? initial() : initial;
      return [stateValues[index], value => { stateValues[index] = typeof value === 'function' ? value(stateValues[index]) : value; }];
    },
    useRef(initial) {
      const index = refIndex++;
      return refs[index] ?? (refs[index] = { current: initial });
    },
    useEffect(callback) { effects.push(callback); },
  };
  const element = (type, props) => ({ type, props: props ?? {} });
  const exports = {};
  vm.runInNewContext(editorCode, {
    exports, console, URL, Element: TestElement, HTMLAnchorElement: TestAnchor,
    window: browser, document,
    sessionStorage: { setItem: (key, value) => storage.set(key, value), getItem: key => storage.get(key) ?? null },
    require(name) {
      if (name === 'react') return react;
      if (name === 'react/jsx-runtime') return { jsx: element, jsxs: element, Fragment: 'fragment' };
      if (name === 'next/link') return { __esModule: true, default: 'link' };
      if (name === '@/lib/supabaseClient') return { supabase: {} };
      if (name === '@/app/tienda/storePresentation') return helpers();
      if (name === '@/app/tienda/data') return { gs: value => `Gs. ${value}` };
      if (name === './storeDraft') return draftExports;
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  function render() {
    stateIndex = 0;
    refIndex = 0;
    effects.length = 0;
    return exports.default();
  }
  function collect(tree) {
    const nodes = [];
    function visit(node) {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(visit); return; }
      nodes.push(node);
      const children = node.props?.children;
      (Array.isArray(children) ? children : [children]).forEach(visit);
    }
    visit(tree);
    return nodes;
  }
  render();
  stateValues[2] = 'vendor';
  stateValues[3] = false;
  let nodes = collect(render());
  const buttons = nodes.filter(node => node.type === 'button');
  assert.ok(buttons.some(node => node.props.children === 'Identidad' && node.props['aria-pressed'] === true));
  assert.ok(buttons.some(node => node.props.children === 'Publicación'));
  const nameInput = nodes.find(node => node.type === 'input' && node.props.value === 'Mi Tienda');
  nameInput.props.onChange({ target: { value: 'Nuevo nombre' } });
  nodes = collect(render());
  assert.ok(nodes.some(node => node.props?.className === 'vnd-store-save-status is-dirty'));
  effects.find(effect => effect.toString().includes('serializeStoreDraft'))();
  assert.ok(storage.get('tukitask_store_draft_vendor').includes('Nuevo nombre'));

  effects.find(effect => effect.toString().includes('beforeunload'))();
  let prevented = false;
  let stopped = false;
  listeners.click({
    defaultPrevented: false, button: 0, target: new TestAnchor('https://example.test/vendedor/productos'),
    preventDefault() { prevented = true; }, stopPropagation() { stopped = true; },
  });
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  let unloadPrevented = false;
  listeners.beforeunload({ preventDefault() { unloadPrevented = true; }, returnValue: undefined });
  assert.equal(unloadPrevented, true);

  nodes.find(node => node.type === 'button' && node.props.children === 'Celular').props.onClick();
  nodes = collect(render());
  const preview = nodes.find(node => node.type === exports.MiniPreview);
  assert.equal(preview.props.mode, 'mobile');
  const mobile = collect(exports.MiniPreview(preview.props));
  assert.ok(mobile.some(node => node.props?.style?.gridTemplateColumns === 'repeat(2, minmax(0, 1fr))'));
  const desktop = collect(exports.MiniPreview({ ...preview.props, mode: 'desktop' }));
  assert.ok(desktop.some(node => node.props?.style?.gridTemplateColumns === 'repeat(4, minmax(0, 1fr))'));
});
