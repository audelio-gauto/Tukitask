import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const signalSource = await readFile(new URL('../src/app/admin/ruta/liveStatus.ts', import.meta.url), 'utf8');
const pageSource = await readFile(new URL('../src/app/admin/ruta/page.tsx', import.meta.url), 'utf8');
const compile = source => ts.transpileModule(source, {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const signal = {};
vm.runInNewContext(compile(signalSource), { exports: signal, Date });

function elements(node) {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  return [node, ...elements(node.props?.children)];
}

function text(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node !== 'object') return String(node);
  if (Array.isArray(node)) return node.map(text).join('');
  return text(node.props?.children);
}

function setup(initialUsers) {
  const slots = [];
  let hook = 0;
  let dirty = false;
  let effects = [];
  let tree;
  let response = { ok: true, json: async () => ({ data: initialUsers }) };
  let directions = { ok: true, json: async () => ({ coords: [] }) };
  const clustered = new Set();
  const mapLayers = new Set();
  const timers = new Map();
  let timerId = 0;
  let bounds;
  let centered;
  const group = {
    addTo() { return this; },
    addLayer(marker) { clustered.add(marker); },
    removeLayer(marker) { clustered.delete(marker); },
    hasLayer(marker) { return clustered.has(marker); },
    zoomToShowLayer(marker, cb) { cb(); },
  };
  const map = {
    remove() {}, invalidateSize() {}, hasLayer: layer => mapLayers.has(layer),
    removeLayer: layer => mapLayers.delete(layer),
    fitBounds: value => { bounds = value; },
    panTo: value => { centered = value; },
  };
  const marker = (position, options) => ({
    position, options,
    addTo() { mapLayers.add(this); return this; },
    setLatLng(value) { this.position = value; return this; },
    getLatLng() { return this.position; },
    setIcon(value) { this.options.icon = value; return this; },
    on() { return this; }, off() { return this; }, bindPopup() { return this; },
    unbindPopup() { return this; }, openPopup() { return this; },
  });
  const leaflet = {
    Icon: { Default: Object.assign(function Default() {}, { mergeOptions() {} }) },
    map: () => map,
    control: { zoom: () => ({ addTo() {} }), attribution: () => ({ addTo() {} }) },
    tileLayer: () => ({ addTo() {} }),
    markerClusterGroup: () => group,
    marker, divIcon: options => options,
    polyline: () => ({ addTo() { mapLayers.add(this); return this; } }),
    latLngBounds: points => points,
  };
  const same = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
  const hooks = {
    useState(initial) {
      const i = hook++;
      if (!slots[i]) slots[i] = { value: initial };
      return [slots[i].value, value => {
        const next = typeof value === 'function' ? value(slots[i].value) : value;
        if (!Object.is(next, slots[i].value)) { slots[i].value = next; dirty = true; }
      }];
    },
    useRef(initial) {
      const i = hook++;
      if (!slots[i]) slots[i] = { current: initial };
      return slots[i];
    },
    useMemo(fn, deps) {
      const i = hook++;
      if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { deps, value: fn() };
      return slots[i].value;
    },
    useCallback(fn, deps) { return hooks.useMemo(() => fn, deps); },
    useEffect(fn, deps) {
      const i = hook++;
      if (!slots[i] || !same(slots[i].deps, deps)) {
        const previous = slots[i];
        slots[i] = { deps };
        effects.push(() => { previous?.cleanup?.(); slots[i].cleanup = fn(); });
      }
    },
  };
  const mocks = {
    react: hooks,
    'leaflet': { default: leaflet },
    'leaflet.markercluster': {},
    'leaflet/dist/leaflet.css': {},
    'leaflet.markercluster/dist/MarkerCluster.css': {},
    './liveStatus': signal,
    '@/lib/supabaseClient': { supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'test' } } }) } } },
    'next/image': { default: () => null },
    '@/components/Icon': { Icon: () => null },
  };
  const exports = {};
  vm.runInNewContext(compile(pageSource), {
    exports, require: name => mocks[name] ?? require(name),
    console: { error() {} }, Date, URL, AbortController,
    setInterval: () => 1, clearInterval() {},
    setTimeout: fn => { const id = ++timerId; timers.set(id, fn); return id; },
    clearTimeout: id => timers.delete(id),
    ResizeObserver: class { observe() {} disconnect() {} },
    fetch: async url => url === '/api/maps/directions' ? directions : response,
  });
  async function flush() {
    for (let i = 0; i < 20; i++) {
      hook = 0;
      dirty = false;
      effects = [];
      tree = exports.default();
      for (const element of elements(tree)) if (element.props?.ref && element.type === 'div') element.props.ref.current = { scrollIntoView() {} };
      const pending = effects;
      pending.forEach(effect => effect());
      await new Promise(resolve => setImmediate(resolve));
      if (!dirty) return;
    }
    throw new Error('render did not settle');
  }
  return {
    flush, clustered, mapLayers, getTree: () => tree, bounds: () => bounds, centered: () => centered,
    setResponse: value => { response = value; },
    setDirections: value => { directions = value; },
    expireRequest: () => [...timers.values()][0](),
    button: label => elements(tree).find(el => el.type === 'button' && text(el).trim() === label),
  };
}

function user(overrides) {
  return {
    id: '1', name: 'Conductor', email: 'd@example.test', role: 'driver',
    transport_mode: null, profile_photo: null, verified: true, lat: -25.3, lng: -57.6,
    updated_at: new Date().toISOString(), online: true, en_route: false, route_status: null,
    pickup_address: null, delivery_address: null,
    pickup: null, delivery: null, job_dest: null, order_stops: null, is_multi_stop: false,
    stop_count: null, banned: false, banned_until: null, suspended: false, ...overrides,
  };
}

test('filtering updates clustered map and centering, including an empty result', async () => {
  const app = setup([
    user({ id: '1', name: 'Driver' }),
    user({ id: '2', name: 'Tecnico', role: 'tecnico', lat: -25.4 }),
  ]);
  await app.flush();
  assert.equal(app.clustered.size, 2);
  app.button('Técnico').props.onClick();
  await app.flush();
  assert.equal(app.clustered.size, 1);
  assert.equal([...app.clustered][0].position[0], -25.4);
  app.button('Centrar').props.onClick();
  assert.equal(app.bounds().length, 1);
  const input = elements(app.getTree()).find(el => el.type === 'input');
  input.props.onChange({ target: { value: 'no existe' } });
  await app.flush();
  assert.equal(app.clustered.size, 0);
});

test('a late directions response cannot redraw a route hidden by filters', async () => {
  const app = setup([
    user({
      id: 'driver', en_route: true, route_status: 'in_transit',
      delivery: { lat: -25.31, lng: -57.61, address: 'Destino' },
    }),
    user({ id: 'tech', name: 'Tecnico', role: 'tecnico', lat: -25.4 }),
  ]);
  let resolveDirections;
  app.setDirections(new Promise(resolve => { resolveDirections = resolve; }));
  await app.flush();
  assert.ok(app.mapLayers.size > 0);
  app.button('Técnico').props.onClick();
  await app.flush();
  assert.equal(app.mapLayers.size, 0);
  resolveDirections({ ok: true, json: async () => ({ coords: [{ lat: -25.3, lng: -57.6 }, { lat: -25.31, lng: -57.61 }] }) });
  await app.flush();
  assert.equal(app.mapLayers.size, 0);
});

test('a timed-out first request shows unavailable data and ignores its late response', async () => {
  const app = setup([]);
  let resolveResponse;
  app.setResponse(new Promise(resolve => { resolveResponse = resolve; }));
  await app.flush();
  app.expireRequest();
  await app.flush();
  assert.match(text(app.getTree()), /Todavía no hay datos disponibles/);
  assert.match(text(app.getTree()), /—TOTAL/);
  resolveResponse({ ok: true, json: async () => ({ data: [user({ name: 'Respuesta tardía' })] }) });
  await app.flush();
  assert.doesNotMatch(text(app.getTree()), /Respuesta tardía/);
  app.setResponse({ ok: true, json: async () => ({ data: [user({ name: 'Recuperado' })] }) });
  app.button('Actualizar').props.onClick();
  await app.flush();
  assert.match(text(app.getTree()), /Recuperado/);
});

test('priority, route detail and failed refresh retain data without claiming it is live', async () => {
  const app = setup([
    user({ id: 'fresh', name: 'Libre' }),
    user({
      id: 'old', name: 'En ruta', en_route: true, route_status: 'in_transit',
      updated_at: new Date(Date.now() - 11 * 60000).toISOString(),
      pickup: { lat: -25.3, lng: -57.6, address: 'Origen prueba' },
      delivery: { lat: -25.31, lng: -57.61, address: 'Destino prueba' },
      order_stops: [{ sequence: 1, address: 'Parada sin GPS', lat: null, lng: null, status: 'pending' }],
    }),
  ]);
  await app.flush();
  const initial = text(app.getTree());
  assert.match(initial, /Atención prioritaria · 1/);
  assert.ok(initial.indexOf('En ruta') < initial.indexOf('Libre'));
  const card = elements(app.getTree()).find(el => el.type === 'button' && text(el).includes('En ruta') && el.props['aria-expanded'] !== undefined);
  card.props.onClick();
  await app.flush();
  assert.equal(app.centered()[0], -25.3);
  const detail = text(app.getTree());
  assert.match(detail, /Estado: En tránsito/);
  assert.match(detail, /Origen: Origen prueba/);
  assert.match(detail, /Destino: Destino prueba/);
  assert.match(detail, /Parada sin GPS/);
  assert.match(detail, /paradas pendientes sin coordenadas/);
  assert.match(detail, /Centrar en el mapa/);
  app.setResponse({ ok: false, json: async () => ({ error: 'Error de prueba' }) });
  app.button('Actualizar').props.onClick();
  await app.flush();
  const failed = text(app.getTree());
  assert.match(failed, /Sin actualización/);
  assert.match(failed, /Se muestran los últimos datos recibidos/);
  assert.match(failed, /En ruta/);
  app.setResponse({ ok: true, json: async () => ({ data: [] }) });
  app.button('Actualizar').props.onClick();
  await app.flush();
  assert.doesNotMatch(text(app.getTree()), /Sin actualización/);
  assert.equal(app.clustered.size, 0);
});
