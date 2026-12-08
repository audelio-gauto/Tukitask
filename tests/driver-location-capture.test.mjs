import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';

const source = await readFile(new URL('../src/app/api/driver-location/route.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;

function setup({ missingColumns = false, writeError = null, readError = null, email = 'driver@test', order = { accepted_by: 'driver@test', client_email: 'client@test' } } = {}) {
  const writes = [];
  const selects = [];
  const location = { lat: -25, lng: -57, updated_at: '2025-01-01T00:01:00Z', captured_at: '2025-01-01T00:00:00Z', accuracy_meters: 12 };
  const absent = { code: '42703', message: 'column captured_at does not exist' };
  const db = {
    from(table) {
      let columns = '';
      return {
        select(value) { columns = value; selects.push(value); return this; },
        eq() { return this; },
        async maybeSingle() {
          if (table === 'orders') return { data: order, error: null };
          if (readError) return { data: null, error: readError };
          if (missingColumns && columns.includes('captured_at')) return { data: null, error: absent };
          return { data: columns.includes('captured_at') ? location : { lat: location.lat, lng: location.lng, updated_at: location.updated_at }, error: null };
        },
        async upsert(value) {
          writes.push(value);
          if (writeError) return { error: writeError };
          return { error: missingColumns && 'captured_at' in value ? absent : null };
        },
      };
    },
  };
  const exports = {};
  vm.runInNewContext(code, {
    exports, URL, Date, console, process: { env: {} },
    require: name => ({
      'next/server': { NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200 }) } },
      '@supabase/supabase-js': { createClient: () => db },
      '@/lib/apiAuth': { getAuthUser: async () => email ? { email } : null, unauthorized: () => ({ status: 401 }) },
      '@/lib/apiError': { serverError: () => ({ status: 500 }) },
    })[name],
  });
  return { ...exports, writes, selects };
}
const post = payload => new Request('https://test.local/api/driver-location', { method: 'POST', body: JSON.stringify(payload) });
const get = () => new Request('https://test.local/api/driver-location?order_id=1');

test('stores capture time separately from heartbeat and clears unknown legacy metadata', async () => {
  const api = setup();
  const timestamp = Date.now() - 60_000;
  assert.equal((await api.POST(post({ lat: -25, lng: -57, captured_at: timestamp, accuracy_meters: 20 }))).status, 200);
  assert.equal(api.writes[0].captured_at, new Date(timestamp).toISOString());
  assert.equal(api.writes[0].accuracy_meters, 20);
  assert.ok(Date.parse(api.writes[0].updated_at) > timestamp);
  assert.equal((await api.POST(post({ lat: -25, lng: -57 }))).status, 200);
  assert.equal(api.writes[1].captured_at, null);
  assert.equal(api.writes[1].accuracy_meters, null);
});

test('supports deployments without migration without inventing capture time', async () => {
  const api = setup({ missingColumns: true, email: 'client@test' });
  const result = await api.GET(get());
  assert.equal(result.status, 200);
  assert.equal(result.body.captured_at, null);
  assert.equal(result.body.accuracy_meters, null);
  assert.equal(api.selects.filter(select => select.includes('lat, lng')).length, 2);
  const writer = setup({ missingColumns: true });
  assert.equal((await writer.POST(post({ lat: -25, lng: -57, captured_at: Date.now() }))).status, 200);
  assert.equal(writer.writes.length, 2);
  assert.equal('captured_at' in writer.writes[1], false);
});

test('rejects invalid metadata and retains authorization and database errors', async () => {
  const api = setup();
  for (const payload of [
    { lat: 100, lng: 1 }, { lat: 1, lng: 2, captured_at: Date.now() + 60_000 },
    { lat: 1, lng: 2, accuracy_meters: -1 },
  ]) assert.equal((await api.POST(post(payload))).status, 400);
  assert.equal(api.writes.length, 0);
  assert.equal((await setup({ email: null }).POST(post({ lat: 1, lng: 2 }))).status, 401);
  assert.equal((await setup({ email: 'other@test' }).GET(get())).status, 401);
  assert.equal((await setup({ readError: { code: '42501', message: 'permission denied' } }).GET(get())).status, 500);
  assert.equal((await setup({ writeError: { code: '42501', message: 'permission denied' } }).POST(post({ lat: 1, lng: 2 }))).status, 500);
});
