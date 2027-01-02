import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const source = await read('src/app/cliente/enviar/tripRequest.ts');
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
const { tripRequestIssue } = await import(`data:text/javascript,${encodeURIComponent(js)}`);

const ready = {
  pickupAddress: 'Origen',
  hasPickupCoordinates: true,
  pickupLoading: false,
  stops: [{ address: 'Destino' }],
  availability: { available: true, label: '3 min' },
  lookupStatus: 'ready',
  offerPrice: 10000,
  noteLength: 0,
  noteMaxLength: 1000,
};

test('remis guidance identifies missing origin and the specific missing stop', () => {
  assert.equal(tripRequestIssue({ ...ready, pickupAddress: ' ' }).kind, 'pickup');
  assert.equal(tripRequestIssue({ ...ready, hasPickupCoordinates: false }).kind, 'pickup');
  assert.equal(tripRequestIssue({ ...ready, pickupAddress: '', pickupLoading: true }).message, 'Detectando tu ubicación…');
  assert.deepEqual(tripRequestIssue({ ...ready, stops: [{ address: 'A' }, { address: ' ' }] }), {
    kind: 'stop', index: 1, message: 'Elegí la dirección de la parada 2.',
  });
  assert.equal(tripRequestIssue({ ...ready, stops: [] }).index, 0);
});

test('remis guidance distinguishes loading, lookup errors, and no drivers', () => {
  const unavailable = { available: false, label: 'Buscando conductores…' };
  assert.deepEqual(tripRequestIssue({ ...ready, availability: unavailable, lookupStatus: 'loading' }), {
    kind: 'availability', message: 'Buscando conductores…', retry: false,
  });
  assert.deepEqual(tripRequestIssue({
    ...ready, availability: { available: false, label: 'No se pudo comprobar disponibilidad' }, lookupStatus: 'error',
  }), { kind: 'availability', message: 'No se pudo comprobar disponibilidad', retry: true });
  assert.deepEqual(tripRequestIssue({ ...ready, availability: unavailable }), {
    kind: 'availability', message: 'No hay conductores disponibles para este móvil por ahora.', retry: true,
  });
});

test('remis guidance requires a positive finite offer and respects the note limit', () => {
  for (const offerPrice of [0, -1, Infinity, NaN]) {
    assert.equal(tripRequestIssue({ ...ready, offerPrice }).kind, 'offer');
  }
  assert.equal(tripRequestIssue({ ...ready, noteLength: 1001 }).kind, 'note');
  assert.equal(tripRequestIssue({ ...ready, noteLength: 1000 }), null);
});

test('remis guidance uses the existing controls and guarded availability refresh', async () => {
  const page = await read('src/app/cliente/enviar/page.tsx');
  assert.match(page, /if \(loading\) \{ refreshRequested = true; return; \}/);
  assert.match(page, /const retry = \(\) => \{[\s\S]*?status: 'loading'[\s\S]*?void load\(\)/);
  assert.match(page, /retryDriverLookupRef\.current === retry/);
  assert.match(page, /orderType === 'viaje' && !showServicePicker\s*\?\s*tripRequestIssue/);
  assert.match(page, /disabled=\{sending \|\| offerPrice <= 0 \|\| !selectedAvailability\.available \|\| Boolean\(tripIssue\)\}/);
  assert.match(page, /tripIssue\.kind === 'stop'\) openSearch\(`stop_\$\{tripIssue\.index\}`\)/);
  assert.match(page, /tripIssue\.kind === 'offer'\) setOfferSheetOpen\(true\)/);
  assert.match(page, /el conductor puede aceptarla o proponer otro monto/i);
});

test('retry queues behind an active lookup and ignores results after cleanup', async () => {
  const page = await read('src/app/cliente/enviar/page.tsx');
  const effect = page.match(/useEffect\(\(\) => \{(\s*const lat = parseFloat\(form\.pickupLat\);[\s\S]*?)\}, \[form\.pickupLat, form\.pickupLng, pickupKey\]\)/);
  assert.ok(effect);
  const requests = [];
  const updates = [];
  const loggedErrors = [];
  const retryDriverLookupRef = { current: null };
  const channel = { on() { return this; }, subscribe() { return this; } };
  const cleanup = runInNewContext(`(() => {${effect[1]}})()`, {
    form: { pickupLat: '-27.451', pickupLng: '-58.986' },
    pickupKey: '-27.451,-58.986',
    retryDriverLookupRef,
    setDriverLookup: value => updates.push(value),
    authFetch: () => new Promise(resolve => requests.push(resolve)),
    supabase: { channel: () => channel, removeChannel() {} },
    document: { hidden: false, addEventListener() {}, removeEventListener() {} },
    setInterval: () => 1,
    clearInterval() {},
    console: { error: (...args) => loggedErrors.push(args) },
  });
  assert.equal(requests.length, 1);
  retryDriverLookupRef.current();
  assert.equal(updates.at(-1).status, 'loading');
  assert.equal(requests.length, 1);
  requests[0]({ ok: true, json: async () => ({ drivers: [] }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 2);
  requests[1]({ ok: false, status: 503 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(updates.at(-1).status, 'error');
  assert.equal(loggedErrors.length, 1);
  retryDriverLookupRef.current();
  assert.equal(requests.length, 3);
  assert.equal(updates.at(-1).status, 'loading');
  cleanup();
  assert.equal(retryDriverLookupRef.current, null);
  requests[2]({ ok: true, json: async () => ({ drivers: [{ vehicle_type: 'auto', lat: 0, lng: 0 }] }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(updates.at(-1).status, 'loading');
});
