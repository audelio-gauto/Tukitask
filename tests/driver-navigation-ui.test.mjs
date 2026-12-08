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
const page = compile(await readFile(new URL('../src/app/driver/navegar/[id]/page.tsx', import.meta.url), 'utf8'));
const locationSource = compile(await readFile(new URL('../src/lib/liveLocation.ts', import.meta.url), 'utf8'));
const location = {};
vm.runInNewContext(locationSource, { exports: location, Date });

function render({ age = 0, status = 'picking_up', eta = 8, error = '', onRetry } = {}) {
  const now = Date.now();
  const order = { id: '1', status, pickup_lat: -25, pickup_lng: -57, delivery_lat: -25.1, delivery_lng: -57.1 };
  const states = [order, null, false, error, { distKm: 2, etaMin: eta, estimated: false }, now, true, true, false];
  let index = 0;
  let retryClick;
  const require = createRequire(import.meta.url);
  const exports = {};
  vm.runInNewContext(page, {
    exports, Date, console,
    require: name => {
      if (name === 'react') return { useEffect() {}, useRef: value => ({ current: value }), useState: () => {
        const i = index++;
        return [states[i], value => { if (i === 9 && onRetry) onRetry(value(0)); }];
      }, useCallback: fn => fn, Suspense: React.Suspense };
      if (name === 'react/jsx-runtime') {
        const runtime = require(name);
        return { ...runtime, jsx: (type, props, ...rest) => {
          if (type === 'button' && props.children === 'Reintentar ruta') retryClick = props.onClick;
          return runtime.jsx(type, props, ...rest);
        } };
      }
      if (name === 'next/navigation') return { useParams: () => ({ id: '1' }), useRouter: () => ({}) };
      if (name === '../../context') return { useWorkerContext: () => ({ email: 'driver@test', navApp: 'waze', driverPos: { lat: -25, lng: -57, capturedAt: now - age, accuracy: 10 } }) };
      if (name === '../../components/ActiveOrders' || name === '@/components/RatingModal') return { __esModule: true, default: () => null };
      if (name === '@/lib/liveLocation') return location;
      if (name === '@/lib/authFetch' || name === '@/lib/geo' || name === '@/lib/mapPins' || name === '@/lib/mapVehicle') return {};
      return require(name);
    },
  });
  const html = renderToStaticMarkup(React.createElement(exports.default));
  if (onRetry) retryClick();
  return html;
}

test('driver sees estimated time only with a recent position and can retry a failed refresh', () => {
  assert.match(render(), /8 min aprox/);
  const stale = render({ age: 91_000, error: 'Sin conexión' });
  assert.doesNotMatch(stale, /8 min aprox/);
  assert.match(stale, /Ubicación sin actualizar/);
  assert.match(stale, /Reintentar/);
});

test('pickup confirmation keeps the pickup stage and unavailable times are explicit', () => {
  const html = render({ status: 'at_pickup', eta: null });
  assert.match(html, /En punto de recogida/);
  assert.match(html, /Tiempo no disponible/);
  assert.match(html, /Reintentar ruta/);
  assert.match(html, /Waze/);
});

test('retrying an unavailable route schedules a new calculation', () => {
  let nextAttempt;
  render({ eta: null, onRetry: value => { nextAttempt = value; } });
  assert.equal(nextAttempt, 1);
});
