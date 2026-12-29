import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import postcss from 'postcss';

const source = await readFile(new URL('../src/app/tienda/producto/[id]/page.tsx', import.meta.url), 'utf8');
const file = ts.createSourceFile('page.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const pageCode = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const helper = file.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'getDescriptionItems');
assert.ok(helper);
const compiled = ts.transpileModule(`${helper.getText(file)}; getDescriptionItems;`, {
  compilerOptions: { target: ts.ScriptTarget.ES2020 },
}).outputText;
const getDescriptionItems = vm.runInNewContext(compiled);

test('solo convierte descripciones con viñetas explícitas y conserva su contenido', () => {
  assert.deepEqual(Array.from(getDescriptionItems('• Potencia: 240 W\n• Batería: 18 h')), [
    'Potencia: 240 W', 'Batería: 18 h',
  ]);
  assert.deepEqual(Array.from(getDescriptionItems('Texto normal con • un símbolo')), []);
  assert.deepEqual(Array.from(getDescriptionItems('• Un solo dato')), []);
  assert.deepEqual(Array.from(getDescriptionItems(null)), []);
});

test('distingue reseñas vacías de errores al cargar o respuestas inválidas', async () => {
  const fetchHelper = file.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'fetchProductReviews');
  assert.ok(fetchHelper);
  const code = ts.transpileModule(`${fetchHelper.getText(file)}; fetchProductReviews;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const load = response => vm.runInNewContext(code, { fetch: async () => response });
  assert.deepEqual(await load({ ok: true, json: async () => ({ reviews: [] }) })('abc'), []);
  await assert.rejects(load({ ok: false })('abc'), /No se pudieron cargar/);
  await assert.rejects(load({ ok: true, json: async () => ({}) })('abc'), /inválida/);
});

test('oculta las flechas de ambas galerías en móvil, tablet y pantallas táctiles', async () => {
  const css = await readFile(new URL('../src/app/tienda/tienda.css', import.meta.url), 'utf8');
  const root = postcss.parse(css);
  let responsiveRule;
  root.walkAtRules('media', rule => {
    if (rule.params.includes('max-width: 1024px') && rule.params.includes('pointer: coarse')) {
      rule.walkRules(candidate => {
        if (candidate.selector.includes('.tnd-pdp2-gallery-main .tnd-pdp2-arrow') &&
            candidate.selector.includes('.tnd-pdp2-lightbox .tnd-pdp2-arrow')) {
          responsiveRule = candidate;
        }
      });
    }
  });
  assert.ok(responsiveRule);
  assert.ok(responsiveRule.nodes.some(node => node.prop === 'display' && node.value === 'none'));
});

function renderProduct(overrides) {
  const product = {
    id: 'product', vendor_id: 'vendor', vendor_email: 'vendor@example.test', name: 'Producto',
    category: 'Hogar', price: 100, floor_price: 50, stock: 5, image: null, gallery: [],
    short_description: null, description: null, negotiable: false, warranty_days: null,
    ...overrides,
  };
  const element = (type, props) => ({ type, props: props ?? {} });
  let stateIndex = 0;
  const react = {
    useState(initial) {
      const value = stateIndex++ === 0 ? product : (typeof initial === 'function' ? initial() : initial);
      return [value, () => {}];
    },
    useEffect() {},
    useRef(initial) { return { current: initial }; },
  };
  const exports = {};
  vm.runInNewContext(pageCode, {
    exports, URLSearchParams, console,
    require(name) {
      if (name === 'react') return react;
      if (name === 'react/jsx-runtime') return { jsx: element, jsxs: element, Fragment: 'fragment' };
      if (name === 'next/image' || name === 'next/link') return { __esModule: true, default: name };
      if (name === 'next/navigation') return { useParams: () => ({ id: product.id }), useRouter: () => ({}) };
      if (name === '@/lib/supabaseClient') return { supabase: {} };
      if (name === '@/lib/authFetch') return { authFetch() {} };
      if (name === '../../cart-context') return { useCart: () => ({ addItem() {} }) };
      if (name === '../../data') return { DEFAULT_DELIVERY_CITIES: [], gs: value => `Gs. ${value}`, normalizeCityName: value => value };
      if (name === './ProductGallery') return { __esModule: true, default: 'ProductGallery' };
      if (name === './shipping') return { findShippingCities: () => [], getShippingCities: () => [] };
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
  visit(exports.default());
  function text(node) {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node !== 'object') return String(node);
    const children = node.props?.children;
    return (Array.isArray(children) ? children : [children]).map(text).join('');
  }
  return {
    nodes,
    buttons: nodes.filter(node => node.type === 'button').map(text),
    gallery: nodes.find(node => node.type === 'ProductGallery'),
  };
}

test('sin stock conserva el aviso y no permite comprar ni negociar', () => {
  const page = renderProduct({ stock: 0, negotiable: true });
  assert.ok(page.nodes.some(node => node.props?.className === 'tnd-pdp2-out-of-stock'));
  assert.ok(!page.buttons.some(label => /Comprar ahora|Negociar precio/.test(label)));
  assert.equal(page.gallery.props.images.length, 0);
});

test('producto no negociable mantiene compra y carrito sin mostrar negociación', () => {
  const page = renderProduct({ image: 'portada', negotiable: false });
  assert.ok(page.buttons.some(label => label.includes('Comprar ahora')));
  assert.ok(page.buttons.some(label => label.includes('Agregar al carrito')));
  assert.ok(!page.buttons.some(label => label.includes('Negociar precio')));
  assert.deepEqual(Array.from(page.gallery.props.images), ['portada']);
  const negotiable = renderProduct({ negotiable: true });
  assert.ok(negotiable.buttons.some(label => label.includes('Negociar precio')));
});
