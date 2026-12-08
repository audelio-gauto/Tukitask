import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const compile = source => ts.transpileModule(source, {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const page = compile(await readFile(new URL('../src/app/cliente/seguimiento/[id]/page.tsx', import.meta.url), 'utf8'));
const locationSource = compile(await readFile(new URL('../src/lib/liveLocation.ts', import.meta.url), 'utf8'));
const location = {};
vm.runInNewContext(locationSource, { exports: location, Date });

function render({ age = 0, known = true, status = 'picking_up', eta = 7, error = '' } = {}) {
  const now = Date.now();
  const order = {
    id: '1', status, accepted_by: 'driver@test', type: 'delivery', driver_name: 'Conductor',
    pickup_address: 'Origen', delivery_address: 'Destino', pickup_lat: -25, pickup_lng: -57,
    delivery_lat: -25.1, delivery_lng: -57.1, offer: 15000,
  };
  const driverLoc = { lat: -25.01, lng: -57.01, updated_at: new Date(now).toISOString(), capturedAt: known ? now - age : null, accuracy: 10 };
  const overrides = new Map([
    [1, order], [4, driverLoc], [6, now], [7, true], [10, false],
    [11, { distKm: 2, etaMin: eta, fromApi: eta !== null }], [13, error],
  ]);
  let index = 0;
  const require = createRequire(import.meta.url);
  const exports = {};
  vm.runInNewContext(page, {
    exports, Date, console, URLSearchParams,
    require: name => {
      if (name === 'react') return { useEffect() {}, useRef: value => ({ current: value }), useState: initial => {
        const i = index++;
        const value = overrides.has(i) ? overrides.get(i) : typeof initial === 'function' ? initial() : initial;
        return [value, () => {}];
      }, useCallback: fn => fn };
      if (name === 'next/navigation') return { useParams: () => ({ id: '1' }), useRouter: () => ({}) };
      if (name === 'next/link') return { __esModule: true, default: ({ children }) => children };
      if (name === 'next/image') return { __esModule: true, default: () => null };
      if (name === '@/components/Icon') return { Icon: () => null };
      if (name === '@/lib/liveLocation') return location;
      if (name === '@/lib/statusPalette') return { getStatusTone: () => ({ color: '#555' }) };
      if (name === '@/components/ChatModal' || name === '@/components/RatingModal' || name === '../../components/SearchingDriver') return { __esModule: true, default: () => null };
      if (name.startsWith('@/lib/')) return {};
      return require(name);
    },
  });
  return renderToStaticMarkup(React.createElement(exports.default));
}

test('client ETA is hidden for stale or unverified coordinates despite a recent heartbeat', () => {
  assert.match(render(), /Llega en 7 min aprox/);
  const stale = render({ age: 91_000 });
  assert.doesNotMatch(stale, /Llega en 7 min/);
  assert.match(stale, /Última ubicación disponible/);
  const unknown = render({ known: false });
  assert.doesNotMatch(unknown, /Llega en 7 min/);
  assert.match(unknown, /Ubicación sin hora GPS confirmada/);
});

test('client sees the pickup stage and explicit route and connection errors', () => {
  const html = render({ status: 'at_pickup', eta: null, error: 'Sin conexión' });
  assert.match(html, /Conductor en recogida/);
  assert.match(html, /En recogida/);
  assert.match(html, /Se muestra la última información disponible/);
  assert.match(html, /Reintentar/);
  assert.match(render({ eta: null }), /Tiempo de llegada no disponible/);
});
