import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const source = await read('src/app/cliente/enviar/serviceRequest.ts');
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
const { serviceRequestIssue } = await import(`data:text/javascript,${encodeURIComponent(js)}`);

const ready = {
  orderType: 'viaje',
  pickupAddress: 'Origen',
  hasPickupCoordinates: true,
  pickupLoading: false,
  stops: [{ address: 'Destino', receiverPhone: '' }],
  availability: { available: true, label: '3 min' },
  lookupStatus: 'ready',
  offerPrice: 10000,
  senderContact: '',
  senderPhone: '',
  shoppingList: '',
  noteLength: 0,
  noteMaxLength: 1000,
};

test('remis guidance identifies missing origin and the specific missing stop', () => {
  assert.equal(serviceRequestIssue({ ...ready, pickupAddress: ' ' }).kind, 'pickup');
  assert.equal(serviceRequestIssue({ ...ready, hasPickupCoordinates: false }).kind, 'pickup');
  assert.equal(serviceRequestIssue({ ...ready, pickupAddress: '', pickupLoading: true }).message, 'Detectando tu ubicación…');
  assert.deepEqual(serviceRequestIssue({ ...ready, stops: [{ address: 'A' }, { address: ' ' }] }), {
    kind: 'stop', index: 1, message: 'Elegí la dirección de la parada 2.',
  });
  assert.equal(serviceRequestIssue({ ...ready, stops: [] }).index, 0);
});

test('remis guidance distinguishes loading, lookup errors, and no drivers', () => {
  const unavailable = { available: false, label: 'Buscando conductores…' };
  assert.deepEqual(serviceRequestIssue({ ...ready, availability: unavailable, lookupStatus: 'loading' }), {
    kind: 'availability', message: 'Buscando conductores…', retry: false,
  });
  assert.deepEqual(serviceRequestIssue({
    ...ready, availability: { available: false, label: 'No se pudo comprobar disponibilidad' }, lookupStatus: 'error',
  }), { kind: 'availability', message: 'No se pudo comprobar disponibilidad', retry: true });
  assert.deepEqual(serviceRequestIssue({ ...ready, availability: unavailable }), {
    kind: 'availability', message: 'No hay conductores disponibles para este móvil por ahora.', retry: true,
  });
});

test('remis guidance requires a positive finite offer and respects the note limit', () => {
  for (const offerPrice of [0, -1, Infinity, NaN]) {
    assert.equal(serviceRequestIssue({ ...ready, offerPrice }).kind, 'offer');
  }
  assert.equal(serviceRequestIssue({ ...ready, noteLength: 1001 }).kind, 'note');
  assert.equal(serviceRequestIssue({ ...ready, noteLength: 1000 }), null);
});

test('delivery and freight retain required sender and optional receiver validation', () => {
  for (const orderType of ['envio', 'flete']) {
    const request = { ...ready, orderType };
    assert.equal(serviceRequestIssue(request).kind, 'sender');
    assert.equal(serviceRequestIssue({ ...request, senderContact: 'Ana', senderPhone: '123' }).kind, 'sender');
    const withSender = { ...request, senderContact: 'Ana', senderPhone: '+595 981 123456' };
    assert.equal(serviceRequestIssue(withSender), null);
    assert.equal(serviceRequestIssue({ ...withSender, noteLength: 1001 }).kind, 'note');
    assert.deepEqual(serviceRequestIssue({
      ...withSender,
      stops: [{ address: 'A', receiverPhone: '' }, { address: 'B', receiverPhone: '123' }],
    }), { kind: 'receiver', message: 'Revisá el teléfono de quien recibe en la parada 2.' });
    assert.equal(serviceRequestIssue({
      ...withSender, stops: [{ address: 'Destino', receiverPhone: '0981-123-456' }],
    }), null);
  }
  assert.equal(serviceRequestIssue({ ...ready, senderPhone: '123' }).kind, 'sender');
  assert.equal(serviceRequestIssue({ ...ready, stops: [{ address: 'A', receiverPhone: '123' }] }).kind, 'receiver');
  assert.equal(serviceRequestIssue({ ...ready, orderType: 'mandadito' }).kind, 'shopping');
});

test('service guidance uses the existing controls and guarded availability refresh', async () => {
  const page = await read('src/app/cliente/enviar/page.tsx');
  assert.match(page, /if \(loading\) \{ refreshRequested = true; return; \}/);
  assert.match(page, /const retry = \(\) => \{[\s\S]*?status: 'loading'[\s\S]*?void load\(\)/);
  assert.match(page, /retryDriverLookupRef\.current === retry/);
  assert.match(page, /!showServicePicker\s*\?\s*serviceRequestIssue/);
  assert.match(page, /disabled=\{sending \|\| offerPrice <= 0 \|\| !selectedAvailability\.available \|\| Boolean\(requestIssue\)\}/);
  assert.match(page, /requestIssue\.kind === 'stop'\) openSearch\(`stop_\$\{requestIssue\.index\}`\)/);
  assert.match(page, /requestIssue\.kind === 'offer'\) setOfferSheetOpen\(true\)/);
  assert.match(page, /requestIssue\.kind === 'sender'\) setSenderOpen\(true\)/);
  assert.match(page, /else setReceiverOpen\(true\)/);
  assert.match(page, /el conductor puede aceptarla o proponer otro monto/i);
});

test('availability notice considers freight vehicles as well as cars and motorcycles', async () => {
  const page = await read('src/app/cliente/enviar/page.tsx');
  const condition = page.match(/: (!serviceCategories\.some\(cat => vehicleAvailability\(driverLookupStatus, nearbyEta\[cat\.vehicle\]\)\.available\)) \?/);
  assert.ok(condition);
  const noAvailableService = runInNewContext(`(nearbyEta => ${condition[1]})`, {
    serviceCategories: [{ vehicle: 'auto' }, { vehicle: 'moto' }, { vehicle: 'motocarro' }, { vehicle: 'camion2t' }],
    driverLookupStatus: 'ready',
    vehicleAvailability: (_status, eta) => ({ available: eta != null }),
  });
  assert.equal(noAvailableService({ motocarro: 5 }), false);
  assert.equal(noAvailableService({ camion2t: 8 }), false);
  assert.equal(noAvailableService({}), true);
});

test('a manually edited offer survives later base and dynamic price updates', async () => {
  const page = await read('src/app/cliente/enviar/page.tsx');
  const updateSource = page.match(/const updateOfferPrice = \(value: number \| \(\(previous: number\) => number\)\) => \{[\s\S]*?\n  \};/);
  const baseEffect = page.match(/useEffect\(\(\) => \{(\s*if \(suggestedPrice > 0 && !offerEditedByClient\.current\)[\s\S]*?)\}, \[suggestedPrice\]\)/);
  const surgeEffect = page.match(/useEffect\(\(\) => \{(\s*if \(surgeData && surgeData\.suggested > 0 && !offerEditedByClient\.current\)[\s\S]*?)\}, \[surgeData\]\)/);
  assert.ok(updateSource && baseEffect && surgeEffect);
  const offerEditedByClient = { current: false };
  let offer = 0;
  const setOfferPrice = value => { offer = typeof value === 'function' ? value(offer) : value; };
  const setPromoResult = () => {};
  const setPromoError = () => {};
  const updateCode = ts.transpileModule(`${updateSource[0]}\nupdateOfferPrice;`, {}).outputText;
  const updateOfferPrice = runInNewContext(updateCode, { offerEditedByClient, setOfferPrice, setPromoResult, setPromoError });
  const base = suggestedPrice => runInNewContext(`(() => {${baseEffect[1]}})()`, { suggestedPrice, offerEditedByClient, setOfferPrice });
  const surge = suggested => runInNewContext(`(() => {${surgeEffect[1]}})()`, { surgeData: { suggested }, offerEditedByClient, setOfferPrice });

  base(10000);
  assert.equal(offer, 10000);
  surge(12000);
  assert.equal(offer, 12000);
  updateOfferPrice(18000);
  base(15000);
  surge(21000);
  assert.equal(offer, 18000);
  updateOfferPrice(previous => previous + 5000);
  surge(24000);
  assert.equal(offer, 23000);
  updateOfferPrice(0);
  base(30000);
  assert.equal(offer, 0);
  assert.match(page, /offerEditedByClient\.current = false; setOfferPrice\(suggestedPrice\); setSuccess\(false\)/);
  assert.equal((page.match(/onClick=\{\(\) => updateOfferPrice/g) ?? []).length, 5);
  assert.match(page, /onChange=\{e => updateOfferPrice\(/);
});

test('accepted driver offer atomically expires competing immediate offers', async () => {
  const migration = await read('sql/migrations/131_atomic_driver_offer_exclusivity.sql');
  assert.match(migration, /pg_advisory_xact_lock\(hashtext\(v_offer\.driver_email\)\)/);
  assert.match(migration, /AND o\.date_scheduled IS NULL/);
  assert.match(migration, /SET status = 'expired', updated_at = now\(\)/);
  assert.match(migration, /AND COALESCE\(other_order\.order_type, 'envio'\) <> 'mandadito'/);
  assert.doesNotMatch(migration, /SET status = 'expired'[\s\S]*scheduled service/i);

  const api = await read('src/app/api/orders/offers/route.ts');
  assert.doesNotMatch(api, /El conductor ya está en otro servicio/);
  assert.match(api, /The PostgreSQL RPC serializes acceptance by driver/);

  const page = await read('src/app/cliente/page.tsx');
  assert.match(page, /event: 'UPDATE'.*table: 'driver_offers'/);
  assert.match(page, /tuki-offer-change/);

  const toast = await read('src/app/cliente/components/OfferIncomingToast.tsx');
  assert.match(toast, /Remove offers already accepted\/rejected\/expired/);
  assert.match(toast, /liveEnvioIds\.has\(visibleOffer\.offerId\)/);
  assert.match(toast, /liveServicioIds\.has\(visibleOffer\.offerId\)/);
  assert.match(toast, /window\.addEventListener\('tuki-offer-change'/);
});

test('remis promo uses the ride amount and remains compatible with envio promos', async () => {
  const page = await read('src/app/cliente/enviar/page.tsx');
  assert.match(page, /body: JSON\.stringify\(\{ code: promoCode\.trim\(\), order_amount: offerPrice \|\| suggestedPrice, order_type: orderType \}\)/);
  assert.match(page, /setPromoResult\(null\);[\s\S]*setPromoError\(null\);[\s\S]*setOfferPrice\(value\)/);
  assert.match(page, /finally \{ setPromoLoading\(false\); \}/);

  const validateRoute = await read('src/app/api/promo/validate/route.ts');
  assert.match(validateRoute, /promo\.applicable_to === 'envio'/);
  assert.match(validateRoute, /\['envio', 'mandadito', 'flete', 'viaje'\]\.includes\(order_type\)/);

  const adminPage = await read('src/app/admin/promos/page.tsx');
  assert.match(adminPage, /<option value="viaje">Solo remis<\/option>/);

  const servicePage = await read('src/app/cliente/servicio/page.tsx');
  assert.match(servicePage, /order_amount: category \? servicePrices\[category\] \?\? 0 : 0/);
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
