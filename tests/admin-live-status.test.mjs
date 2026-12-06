import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';

async function load(path, mocks = {}) {
  const source = await readFile(new URL(`../${path}`, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, require: name => mocks[name], console, URL });
  return exports;
}

const signal = await load('src/app/admin/ruta/liveStatus.ts');
const constants = await load('src/lib/constants.ts');

async function route(tables, authenticated = true) {
  const calls = [];
  const db = {
    auth: { admin: { listUsers: async () => ({ data: { users: [] }, error: null }) } },
    from(table) {
      calls.push(table);
      const filters = [];
      let invalidColumns = false;
      const builder = {
        select(columns) {
          if (table === 'tecnico_jobs') {
            const validColumns = ['tecnico_email', 'address', 'lat', 'lng', 'status', 'id'];
            invalidColumns = columns.split(',').some(column => !validColumns.includes(column.trim()));
          }
          return builder;
        },
        in(column, values) { filters.push(row => values.includes(row[column])); return builder; },
        gte(column, value) { filters.push(row => row[column] >= value); return builder; },
        then(resolve, reject) {
          const value = tables[table];
          return Promise.resolve((value && !Array.isArray(value)) || invalidColumns
            ? { data: null, error: invalidColumns ? { message: 'Unknown column' } : value }
            : { data: (value ?? []).filter(row => filters.every(filter => filter(row))), error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  };
  const mocks = {
    '@/app/admin/ruta/liveStatus': signal,
    '@/lib/constants': constants,
    '@/lib/apiAuth': {
      getAuthAdmin: async () => authenticated ? { email: 'admin@example.test' } : null,
      unauthorized: () => ({ status: 401 }),
      sbAdmin: () => db,
    },
    'next/server': {
      NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200 }) },
    },
  };
  const { GET } = await load('src/app/api/admin/ruta/live/route.ts', mocks);
  return { GET, calls };
}

test('GPS signal uses the same ten-minute boundary as the route screen', () => {
  const now = Date.now();
  assert.equal(signal.isStaleSignal({ online: true, updated_at: new Date(now - 600000).toISOString() }, now), false);
  assert.equal(signal.isStaleSignal({ online: true, updated_at: new Date(now - 600001).toISOString() }, now), true);
  assert.equal(signal.isStaleSignal({ online: true, updated_at: null }, now), true);
  assert.equal(signal.isStaleSignal({ online: true, updated_at: 'invalid' }, now), true);
  assert.equal(signal.isStaleSignal({ online: false, updated_at: null }, now), false);
});

test('route attention and data freshness distinguish missing signal from stale page data', () => {
  const now = Date.now();
  assert.equal(signal.needsRouteAttention({ online: true, en_route: true, updated_at: null }, now), true);
  assert.equal(signal.needsRouteAttention({ online: true, en_route: false, updated_at: null }, now), false);
  assert.equal(signal.needsRouteAttention({ online: true, en_route: true, updated_at: new Date(now - 600000).toISOString() }, now), false);
  assert.equal(signal.needsRouteAttention({ online: true, en_route: true, updated_at: new Date(now - 600001).toISOString() }, now), true);
  assert.equal(signal.isLiveDataStale(null, now), false);
  assert.equal(signal.isLiveDataStale(now - 90000, now), false);
  assert.equal(signal.isLiveDataStale(now - 90001, now), true);
});

test('admin summary counts active workers and missing GPS without fetching profiles', async () => {
  const tables = {
    users: [
      { email: 'driver@example.test', role: 'driver' },
      { email: 'tech@example.test', role: 'servicio' },
      { email: 'idle@example.test', role: 'driver' },
    ],
    driver_locations: [{ driver_email: 'driver@example.test', updated_at: new Date().toISOString() }],
    orders: [{ accepted_by: 'driver@example.test', status: 'accepted' }],
    tecnico_jobs: [{ tecnico_email: 'tech@example.test', status: 'en_camino' }],
  };
  const { GET, calls } = await route(tables);
  const response = await GET(new Request('https://tuki.test/api/admin/ruta/live?summary=1'));
  assert.equal(response.status, 200);
  assert.equal(response.body.en_route, 2);
  assert.equal(response.body.no_signal, 1);
  assert.ok(!calls.includes('driver_profiles'));
  assert.deepEqual(Object.keys(response.body).sort(), ['en_route', 'no_signal']);
  const unauthorized = await route(tables, false);
  assert.equal((await unauthorized.GET(new Request('https://tuki.test/api/admin/ruta/live?summary=1'))).status, 401);
});

test('summary recognizes existing active driver and technician states', async () => {
  const driverStatuses = ['accepted', 'awaiting_payment', 'payment_confirmed', 'picking_up', 'at_pickup', 'in_transit', 'returning', 'driver_returning', 'return_delivered', 'return_rejected'];
  const jobStatuses = ['accepted', 'en_camino', 'llegue', 'en_proceso', 'completion_pending'];
  const users = [
    ...driverStatuses.map((status, i) => ({ email: `d${i}@example.test`, role: 'driver' })),
    ...jobStatuses.map((status, i) => ({ email: `t${i}@example.test`, role: 'tecnico' })),
    { email: 'finished@example.test', role: 'tecnico' },
  ];
  const tables = {
    users,
    driver_locations: [],
    orders: driverStatuses.map((status, i) => ({ accepted_by: `d${i}@example.test`, status })),
    tecnico_jobs: [
      ...jobStatuses.map((status, i) => ({ tecnico_email: `t${i}@example.test`, status })),
      { tecnico_email: 'finished@example.test', status: 'completado' },
    ],
  };
  const { GET } = await route(tables);
  const response = await GET(new Request('https://tuki.test/api/admin/ruta/live?summary=1'));
  assert.equal(response.status, 200);
  assert.equal(response.body.en_route, driverStatuses.length + jobStatuses.length);
  assert.equal(response.body.no_signal, response.body.en_route);
});

test('full map returns drivers and technicians with active routes and real job coordinates', async () => {
  const tables = {
    users: [
      { id: 'driver', email: 'driver@example.test', role: 'driver' },
      { id: 'tech', email: 'tech@example.test', role: 'tecnico' },
    ],
    driver_locations: [{ driver_email: 'driver@example.test', lat: -25.3, lng: -57.6, updated_at: new Date().toISOString() }],
    orders: [{ accepted_by: 'driver@example.test', status: 'at_pickup', pickup_lat: -25.3, pickup_lng: -57.6, pickup_address: 'Origen' }],
    tecnico_jobs: [{ tecnico_email: 'tech@example.test', status: 'en_proceso', lat: -25.2, lng: -57.5, address: 'Destino' }],
    driver_profiles: [],
    tecnico_settings: [],
  };
  const { GET } = await route(tables);
  const response = await GET(new Request('https://tuki.test/api/admin/ruta/live'));
  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 2);
  const driver = response.body.data.find(user => user.id === 'driver');
  const technician = response.body.data.find(user => user.id === 'tech');
  assert.equal(driver.en_route, true);
  assert.equal(driver.route_status, 'at_pickup');
  assert.equal(driver.pickup_address, 'Origen');
  assert.equal(driver.lat, -25.3);
  assert.equal(technician.en_route, true);
  assert.equal(technician.route_status, 'en_proceso');
  assert.equal(technician.job_dest.lat, -25.2);
  assert.equal(technician.job_dest.lng, -57.5);
  assert.equal(technician.job_dest.address, 'Destino');
  assert.equal(technician.delivery_address, 'Destino');
});

test('addresses remain available when a route has no coordinates', async () => {
  const { GET } = await route({
    users: [{ id: 'tech', email: 'tech@example.test', role: 'tecnico' }],
    tecnico_jobs: [{ tecnico_email: 'tech@example.test', status: 'accepted', lat: null, lng: null, address: 'Dirección sin GPS' }],
  });
  const response = await GET(new Request('https://tuki.test/api/admin/ruta/live'));
  assert.equal(response.status, 200);
  assert.equal(response.body.data[0].job_dest, null);
  assert.equal(response.body.data[0].delivery_address, 'Dirección sin GPS');
});

test('summary fails instead of reporting zero when locations or active jobs cannot be loaded', async () => {
  for (const failedTable of ['driver_locations', 'orders', 'tecnico_jobs']) {
    const tables = {
      users: [{ email: 'd@example.test', role: 'driver' }, { email: 't@example.test', role: 'tecnico' }],
      driver_locations: [], orders: [], tecnico_jobs: [],
      [failedTable]: { message: 'database unavailable', code: '42703' },
    };
    const { GET } = await route(tables);
    const response = await GET(new Request('https://tuki.test/api/admin/ruta/live?summary=1'));
    assert.equal(response.status, 500, failedTable);
    assert.match(response.body.error, /No se pudieron cargar las rutas/);
    assert.doesNotMatch(response.body.error, /\[object Object\]/);
  }
});
