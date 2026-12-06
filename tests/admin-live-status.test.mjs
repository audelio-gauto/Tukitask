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

async function route(tables, authenticated = true) {
  const calls = [];
  const db = {
    from(table) {
      calls.push(table);
      const filters = [];
      const builder = {
        select() { return builder; },
        in(column, values) { filters.push(row => values.includes(row[column])); return builder; },
        gte(column, value) { filters.push(row => row[column] >= value); return builder; },
        then(resolve, reject) {
          const value = tables[table];
          return Promise.resolve(value instanceof Error
            ? { data: null, error: value }
            : { data: (value ?? []).filter(row => filters.every(filter => filter(row))), error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  };
  const mocks = {
    '@/app/admin/ruta/liveStatus': signal,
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

test('admin summary counts active workers and missing GPS without fetching profiles', async () => {
  const tables = {
    users: [
      { email: 'driver@example.test', role: 'driver' },
      { email: 'tech@example.test', role: 'servicio' },
      { email: 'idle@example.test', role: 'driver' },
    ],
    driver_locations: [{ driver_email: 'driver@example.test', updated_at: new Date().toISOString() }],
    orders: [{ accepted_by: 'driver@example.test', status: 'accepted' }],
    tecnico_jobs: [{ tecnico_email: 'tech@example.test', status: 'en_route' }],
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

test('summary fails instead of reporting zero when locations or active jobs cannot be loaded', async () => {
  for (const failedTable of ['driver_locations', 'orders', 'tecnico_jobs']) {
    const tables = {
      users: [{ email: 'd@example.test', role: 'driver' }, { email: 't@example.test', role: 'tecnico' }],
      driver_locations: [], orders: [], tecnico_jobs: [],
      [failedTable]: new Error('database unavailable'),
    };
    const { GET } = await route(tables);
    const response = await GET(new Request('https://tuki.test/api/admin/ruta/live?summary=1'));
    assert.equal(response.status, 500, failedTable);
  }
});
