import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';

const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const dataCode = compile(await readFile(new URL('../src/app/tienda/data.ts', import.meta.url), 'utf8'));
const shippingCode = compile(await readFile(new URL('../src/app/tienda/producto/[id]/shipping.ts', import.meta.url), 'utf8'));
const pageCode = compile(await readFile(new URL('../src/app/tienda/producto/[id]/page.tsx', import.meta.url), 'utf8'));
const data = {};
vm.runInNewContext(dataCode, { exports: data });
const shipping = {};
vm.runInNewContext(shippingCode, { exports: shipping, require: () => data });

test('precios y plazos desconocidos no se convierten en envío gratis', () => {
  const cities = shipping.getShippingCities([
    { city: 'Luque', shipping_price: 25000, delivery_days: 4 },
    { city: 'Asunción', free_shipping: true, shipping_price: 25000 },
    { city: 'Lambaré' },
    { city: 'Capiatá', shipping_price: 'inválido', delivery_days: -1 },
    { city: 'Limpio', shipping_price: 0 },
    'legacy',
  ]);
  assert.equal(cities.length, 5);
  assert.equal(cities[0].shippingPrice, 25000);
  assert.equal(cities[1].freeShipping, true);
  assert.equal(cities[2].shippingPrice, null);
  assert.equal(cities[3].shippingPrice, null);
  assert.equal(cities[3].deliveryDays, null);
  assert.equal(cities[4].shippingPrice, 0);
  assert.equal(cities[4].freeShipping, false);
});

test('busca sin tildes sin seleccionar coincidencias parciales', () => {
  const cities = shipping.getShippingCities([
    { city: 'San Lorenzo' }, { city: 'San Antonio' }, { city: 'Asunción' },
  ]);
  assert.deepEqual(Array.from(shipping.findShippingCities(cities, 'san'), city => city.city), ['San Lorenzo', 'San Antonio']);
  assert.deepEqual(Array.from(shipping.findShippingCities(cities, 'asuncion'), city => city.city), ['Asunción']);
  assert.equal(shipping.findShippingCities(cities, 'san antonio extra').length, 0);
});

function harness(initialShipping) {
  const product = { id: 'p', vendor_id: 'v', vendor_email: 'v@test', name: 'Producto', category: 'Hogar',
    price: 100, floor_price: 50, stock: 5, image: null, gallery: [], short_description: null,
    description: null, negotiable: false, warranty_days: null };
  const slots = [];
  let cursor = 0;
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) {
        slots[i] = i === 0 ? product : initial?.status === 'loading' ? { ...initialShipping, vendorId: 'v' } : initial;
      }
      return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
    },
    useEffect() {},
    useRef(initial) { return { current: initial }; },
  };
  const element = (type, props) => ({ type, props: props ?? {} });
  const exports = {};
  vm.runInNewContext(pageCode, {
    exports, URLSearchParams, console,
    require(name) {
      if (name === 'react') return react;
      if (name === 'react/jsx-runtime') return { jsx: element, jsxs: element, Fragment: 'fragment' };
      if (name === 'next/image' || name === 'next/link') return { __esModule: true, default: name };
      if (name === 'next/navigation') return { useParams: () => ({ id: 'p' }), useRouter: () => ({}) };
      if (name === '@/lib/supabaseClient') return { supabase: {} };
      if (name === '@/lib/authFetch') return { authFetch() {} };
      if (name === '../../cart-context') return { useCart: () => ({ addItem() {} }) };
      if (name === '../../data') return data;
      if (name === './shipping') return shipping;
      if (name === './ProductGallery') return { __esModule: true, default: 'ProductGallery' };
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  function render() {
    cursor = 0;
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
      text,
      button: label => nodes.find(node => node.type === 'button' && text(node) === label),
      input: () => nodes.find(node => node.props?.id === 'shipping-city'),
      result: () => nodes.find(node => node.props?.className === 'tnd-shipping-result'),
    };
  }
  return { render };
}

test('selección explícita, resumen y cambio de búsqueda no conservan resultado anterior', () => {
  const cities = shipping.getShippingCities([
    { city: 'San Lorenzo', shipping_price: 25000, delivery_days: 4 },
    { city: 'San Antonio', free_shipping: true },
    { city: 'Asunción' },
  ]);
  const h = harness({ status: 'ready', cities });
  let ui = h.render();
  ui.button('🚚 Envío').props.onClick();
  ui = h.render();
  ui.input().props.onChange({ target: { value: 'san' } });
  ui = h.render();
  ui.button('Verificar').props.onClick();
  ui = h.render();
  assert.equal(ui.result(), undefined);
  assert.ok(ui.button('San Lorenzo'));
  assert.ok(ui.button('San Antonio'));
  ui.button('San Lorenzo').props.onClick();
  ui = h.render();
  assert.match(ui.text(ui.result()), /25.000/);
  assert.match(ui.text(ui.result()), /estimada: 4 días/);
  assert.ok(ui.nodes.some(node => node.type === 'strong' && ui.text(node) === 'Envío a San Lorenzo'));
  ui.button('Cambiar ciudad').props.onClick();
  ui = h.render();
  assert.equal(ui.result(), undefined);
  ui.button('San Antonio').props.onClick();
  ui = h.render();
  assert.match(ui.text(ui.result()), /Envío gratis/);
  ui.input().props.onChange({ target: { value: 'asuncion' } });
  ui = h.render();
  assert.equal(ui.result(), undefined);
  ui.button('Verificar').props.onClick();
  ui = h.render();
  assert.match(ui.text(ui.result()), /Costo a confirmar/);
  ui.input().props.onChange({ target: { value: 'inexistente' } });
  ui = h.render();
  assert.ok(ui.nodes.some(node => ui.text(node) === 'No encontramos esa ciudad. Probá con otro nombre.'));
});

test('carga fallida o configuración ausente no anuncian cobertura ficticia', () => {
  for (const [status, message] of [
    ['error', 'No se pudo consultar la cobertura.'],
    ['unconfigured', 'La cobertura y el costo de envío están a confirmar'],
  ]) {
    const h = harness({ status });
    h.render().button('🚚 Envío').props.onClick();
    const ui = h.render();
    assert.ok(ui.nodes.some(node => ui.text(node).includes(message)));
    assert.equal(ui.input(), undefined);
  }
});
