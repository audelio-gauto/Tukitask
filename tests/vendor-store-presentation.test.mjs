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

test('destacados respetan el orden manual y omiten productos no publicados', () => {
  const { featuredStoreProducts } = helpers();
  const products = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }];
  const ids = result => Array.from(result, item => item.id);
  assert.deepEqual(ids(featuredStoreProducts(products)), ['a', 'b', 'c', 'd']);
  assert.deepEqual(ids(featuredStoreProducts(products, ['c', 'missing', 'a', 'c'])), ['c', 'a']);
  assert.deepEqual(ids(featuredStoreProducts(products, [])), []);
  assert.deepEqual(ids(featuredStoreProducts(products, ['e', 'd', 'c', 'b', 'a'])), ['e', 'd', 'c', 'b']);
});

test('el contraste calcula la relación WCAG y rechaza colores incompletos', () => {
  const { contrastRatio } = helpers();
  assert.equal(contrastRatio('#000', '#fff'), 21);
  assert.equal(contrastRatio('#ffffff', '#ffffff'), 1);
  assert.equal(contrastRatio('#12', '#fff'), null);
});

test('metadatos usan los textos guardados solo cuando la tienda está verificada', async () => {
  const source = await readFile(new URL('../src/app/tienda/[vendor_id]/page.tsx', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports = {};
  let blocked = false;
  let calls = 0;
  const config = { seoTitle: '  Mi  negocio  ', seoDescription: '  Productos\nreales ', storeName: 'Nombre', heroDescription: 'Descripción' };
  vm.runInNewContext(compiled, {
    exports, Request, AbortSignal, console, process: { env: { NEXT_PUBLIC_SUPABASE_URL: 'https://example.test', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test' } },
    require(name) {
      if (name === 'react/jsx-runtime') return { jsx() {} };
      if (name === './Storefront') return { __esModule: true, default() {} };
      if (name === '@/app/api/tienda/vendor-verification/route') return { GET: async () => ({ ok: true, json: async () => ({ blocked }) }) };
      if (name === '@supabase/supabase-js') return { createClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ abortSignal: () => ({ maybeSingle: async () => { calls++; return { data: { config }, error: null }; } }) }) }) }) }) };
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  const params = Promise.resolve({ vendor_id: '12345678-1234-1234-1234-123456789abc' });
  const result = await exports.generateMetadata({ params });
  assert.equal(result.title, 'Mi negocio');
  assert.equal(result.description, 'Productos reales');
  assert.equal(result.openGraph.title, 'Mi negocio');
  assert.equal(result.twitter.description, 'Productos reales');
  blocked = true;
  assert.equal(Object.keys(await exports.generateMetadata({ params })).length, 0);
  assert.equal(calls, 1);
  assert.equal(Object.keys(await exports.generateMetadata({ params: Promise.resolve({ vendor_id: 'invalid' }) })).length, 0);
});

test('el recorte conserva la proporción y respeta posición y acercamiento', async () => {
  const source = await readFile(new URL('../src/app/vendedor/plantillas/imageCrop.ts', import.meta.url), 'utf8');
  const exports = {};
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, { exports });
  const square = exports.cropRectangle(1600, 900, 1, 1, 50, 50);
  assert.equal(square.x, 350);
  assert.equal(square.width, 900);
  assert.equal(square.height, 900);
  const zoomed = exports.cropRectangle(1600, 900, 2, 2, 100, 0);
  assert.equal(zoomed.x, 800);
  assert.equal(zoomed.y, 0);
  assert.equal(zoomed.width, 800);
  assert.equal(zoomed.height, 400);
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
  const pageSource = await readFile(new URL('../src/app/tienda/[vendor_id]/Storefront.tsx', import.meta.url), 'utf8');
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
  const tree = exports.default({});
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

  stateIndex = 0;
  const previewTree = exports.default({ preview: {
    vendorId: 'vendor', products, categoryLabels: { electronica: 'Electrónica' },
    productsLoading: false, productsError: false, verified: false,
    cfg: { ...config, featuredProductIds: ['two', 'missing', 'one'], showStoreLocation: true,
      pickupCity: 'Asunción', pickupAddress: 'Dirección privada', showBusinessHours: true,
      openDays: ['lunes', 'martes'], openFrom: '08:00', openTo: '18:00' },
  } });
  const previewNodes = [];
  function collectPreview(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(collectPreview);
    previewNodes.push(node);
    collectPreview(node.props?.children);
  }
  collectPreview(previewTree);
  const previewText = text(previewTree);
  assert.match(previewText, /Productos destacados/);
  assert.match(previewText, /Ciudad: Asunción/);
  assert.match(previewText, /lunes, martes.*08:00–18:00/);
  assert.doesNotMatch(previewText, /Dirección privada/);
  assert.deepEqual(previewNodes.filter(node => node.props?.className === 'tnd-store-recent-card').map(node => node.props.href), [
    '/tienda/producto/two', '/tienda/producto/one',
  ]);
  stateIndex = 0;
  const privateTree = exports.default({ preview: {
    vendorId: 'vendor', products, categoryLabels: {}, productsLoading: false, productsError: false, verified: false,
    cfg: { ...config, pickupCity: 'Asunción', openDays: ['lunes'], openFrom: '08:00', openTo: '18:00' },
  } });
  assert.doesNotMatch(text(privateTree), /Asunción|08:00/);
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
  const selected = exports.restoreStoreDraft('[{"key":"featuredProductIds","value":["b","a"]},{"key":"showBusinessHours","value":true}]', ['featuredProductIds', 'showBusinessHours']);
  assert.deepEqual(Array.from(selected.values.featuredProductIds), ['b', 'a']);
  assert.equal(selected.values.showBusinessHours, true);
  assert.throws(() => exports.restoreStoreDraft('[{"key":"featuredProductIds","value":[42]}]', ['featuredProductIds']), /inválido/);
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
  const supabase = {
    auth: { getUser: async () => ({ data: { user: { id: 'vendor' } }, error: null }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { config: { storeName: 'Guardada' } }, error: null }) }) }) }),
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
  const StorePreviewFrame = () => null;
  const ImageCropper = () => null;
  const exports = {};
  vm.runInNewContext(editorCode, {
    exports, console, URL, Element: TestElement, HTMLAnchorElement: TestAnchor,
    window: browser, document,
    sessionStorage: { setItem: (key, value) => storage.set(key, value), getItem: key => storage.get(key) ?? null, removeItem: key => storage.delete(key) },
    require(name) {
      if (name === 'react') return react;
      if (name === 'react/jsx-runtime') return { jsx: element, jsxs: element, Fragment: 'fragment' };
      if (name === 'next/link') return { __esModule: true, default: 'link' };
      if (name === '@/lib/supabaseClient') return { supabase };
      if (name === '@/app/tienda/storePresentation') return helpers();
      if (name === '@/app/tienda/data') return { gs: value => `Gs. ${value}` };
      if (name === './storeDraft') return draftExports;
      if (name === './StorePreviewFrame') return { __esModule: true, default: StorePreviewFrame };
      if (name === './ImageCropper') return { __esModule: true, default: ImageCropper };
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
  const preview = nodes.find(node => node.type === StorePreviewFrame);
  assert.equal(preview.props.mode, 'mobile');
  assert.equal(preview.props.preview.cfg.storeName, 'Nuevo nombre');
  assert.equal(preview.props.preview.cfg.pickupCity, undefined);
  assert.equal(preview.props.preview.cfg.openFrom, undefined);
  stateValues[0] = { ...stateValues[0], pickupCity: 'Asunción', pickupAddress: 'Privada', pickupReference: 'Referencia privada', openFrom: '08:00', openTo: '18:00', openDays: ['lunes'], showStoreLocation: true, showBusinessHours: true };
  nodes = collect(render());
  const visiblePreview = nodes.find(node => node.type === StorePreviewFrame).props.preview.cfg;
  assert.equal(visiblePreview.pickupCity, 'Asunción');
  assert.equal(visiblePreview.openFrom, '08:00');
  assert.equal(visiblePreview.pickupAddress, undefined);
  assert.equal(visiblePreview.pickupReference, undefined);

  const discard = nodes.find(node => node.type === 'button' && node.props.children === 'Descartar cambios');
  await discard.props.onClick();
  assert.ok(storage.has('tukitask_store_draft_vendor'));
  browser.confirm = () => true;
  await discard.props.onClick();
  nodes = collect(render());
  assert.ok(nodes.some(node => node.type === 'input' && node.props.value === 'Guardada'));
  assert.ok(!storage.has('tukitask_store_draft_vendor'));
  assert.ok(nodes.some(node => node.props?.className === 'vnd-store-save-status'));
});
