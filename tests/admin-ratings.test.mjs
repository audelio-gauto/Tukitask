import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const compile = source => ts.transpileModule(source, {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

async function setup({ orders = [], jobs = [], missingNote = false, failTable = null, pageCap = 1000, authenticated = true, rpcResult = null } = {}) {
  const calls = [];
  const db = {
    async rpc(name, args) {
      calls.push({ rpc: name, args });
      return rpcResult ?? { data: null, error: { code: 'PGRST202', message: 'function not found' } };
    },
    from(table) {
      let columns = '';
      let first = 0;
      let last = 0;
      let probe = false;
      const builder = {
        select(value) { columns = value; return this; },
        or() { return this; },
        order() { return this; },
        range(start, end) { first = start; last = end; return this; },
        limit() { probe = true; return this; },
        then(resolve, reject) {
          calls.push({ table, columns, first, probe });
          if (table === failTable) return Promise.resolve({ data: null, count: null, error: { code: 'XX000', message: 'database unavailable' } }).then(resolve, reject);
          if (probe) return Promise.resolve(missingNote
            ? { data: null, error: { code: '42703', message: 'column client_rating_given_note does not exist' } }
            : { data: [], error: null }).then(resolve, reject);
          const rows = table === 'orders' ? orders : jobs;
          const rated = rows.filter(row => table === 'orders'
            ? row.driver_rating != null || row.client_rating != null
            : row.tecnico_rating != null || row.client_rating_given != null);
          return Promise.resolve({ data: rated.slice(first, Math.min(last + 1, first + pageCap)), count: rated.length, error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  };
  const exports = {};
  vm.runInNewContext(compile(await read('src/app/api/admin/ratings/route.ts')), {
    exports, URL, console: { error() {}, warn() {} },
    require: name => ({
      'next/server': { NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200 }) } },
      '@/lib/apiAuth': {
        getAuthAdmin: async () => authenticated ? { email: 'admin@example.test' } : null,
        unauthorized: () => ({ status: 401 }),
        sbAdmin: () => db,
      },
    })[name],
  });
  return { GET: exports.GET, calls };
}

const request = (query = '') => new Request(`https://tuki.test/api/admin/ratings${query}`);

test('reads actual trip and service ratings for all parties without inventing rating dates', async () => {
  const { GET } = await setup({
    orders: [
      { id: '1', client_email: 'Client@example.test', accepted_by: 'Driver@example.test', driver_rating: 5, client_rating: 2, client_rating_note: 'mala conducta', completed_at: '2021-01-01T00:00:00Z' },
      { id: '2', client_email: 'client@example.test', accepted_by: 'driver@example.test', driver_rating: 3, client_rating: null, completed_at: null },
      { id: '3', client_email: 'client@example.test', accepted_by: 'driver@example.test', driver_rating: 1, driver_rating_note: 'mala conducta', client_rating: null, completed_at: '2023-01-01T00:00:00Z' },
    ],
    jobs: [
      { id: '4', client_email: 'client@example.test', tecnico_email: 'tech@example.test', tecnico_rating: 4, tecnico_rating_note: 'bien', client_rating_given: 1, client_rating_given_note: 'tarde', completed_at: '2022-01-01T00:00:00Z' },
    ],
  });
  const result = await GET(request());
  assert.equal(result.status, 200);
  assert.equal(result.body.stats.totalRatings, 6);
  assert.equal(result.body.stats.avgOverall, 2.67);
  assert.equal(result.body.stats.oneStarCount, 2);
  assert.equal(result.body.top10.length, 1);
  assert.equal(result.body.top10[0].email, 'driver@example.test');
  assert.equal(result.body.top10[0].avg, 3);
  assert.equal(result.body.top10[0].count, 3);
  assert.ok(result.body.topKeywords.some(word => word.word === 'conducta' && word.count === 2));
  assert.ok(result.body.recent_ratings.some(r => r.context === 'Técnico → cliente' && r.comment === 'tarde'));
  assert.ok(result.body.recent_ratings.some(r => r.context === 'Cliente → técnico' && r.rated_email === 'tech@example.test'));
  assert.equal(result.body.recent_ratings.find(r => r.score === 3).completed_at, null);
  assert.equal(result.body.recent_ratings[0].score, 1);
});

test('paginates even when the database page cap is smaller than requested', async () => {
  const orders = Array.from({ length: 5 }, (_, id) => ({
    id: String(id), client_email: 'c@example.test', accepted_by: 'd@example.test',
    driver_rating: 5, client_rating: null, completed_at: null,
  }));
  const { GET, calls } = await setup({ orders, pageCap: 2 });
  const result = await GET(request());
  assert.equal(result.body.stats.totalRatings, 5);
  assert.deepEqual(calls.filter(call => call.table === 'orders').map(call => call.first), [0, 2, 4]);
});

test('missing optional technician comment column is visible, other database failures are errors', async () => {
  const job = { id: '1', client_email: 'c@example.test', tecnico_email: 't@example.test', tecnico_rating: null, client_rating_given: 1, completed_at: null };
  const { GET, calls } = await setup({ jobs: [job], missingNote: true });
  const result = await GET(request());
  assert.equal(result.status, 200);
  assert.equal(result.body.stats.totalRatings, 1);
  assert.match(result.body.warnings[0], /comentarios de técnicos a clientes/i);
  assert.ok(!calls.find(call => call.table === 'tecnico_jobs' && !call.probe).columns.includes('client_rating_given_note'));
  for (const failTable of ['orders', 'tecnico_jobs']) {
    const failing = await setup({ failTable });
    const error = await failing.GET(request());
    assert.equal(error.status, 500);
    assert.match(error.body.error, /No se pudieron cargar/);
    assert.ok(!error.body.stats);
  }
  const unauthenticated = await setup({ authenticated: false });
  assert.equal((await unauthenticated.GET(request())).status, 401);
  assert.equal(unauthenticated.calls.length, 0);
});

test('missing participants and incomplete or invalid data are not reported as normal results', async () => {
  const { GET } = await setup({
    orders: [{ id: '1', client_email: 'c@example.test', accepted_by: null, driver_rating: 4, client_rating: null, completed_at: null }],
  });
  const result = await GET(request());
  assert.equal(result.body.stats.totalRatings, 1);
  assert.equal(result.body.top10.length, 0);
  assert.match(result.body.warnings[0], /sin destinatario|no tienen destinatario/i);
  const invalid = await setup({ jobs: [{ id: '1', client_email: 'c@example.test', tecnico_email: 't@example.test', tecnico_rating: 9, client_rating_given: null }] });
  assert.equal((await invalid.GET(request())).status, 500);
  const incomplete = await setup({ orders: [{ id: '1', driver_rating: 5 }], pageCap: 0 });
  assert.equal((await incomplete.GET(request())).status, 500);
});

test('dashboard renders history and individual ratings even below the ranking threshold', async () => {
  const source = compile(await read('src/app/admin/ratings/page.tsx'));
  const require = createRequire(import.meta.url);
  const exports = {};
  const data = {
    bottom10: [], top10: [],
    recent_ratings: [{ entry_id: '1:driver', score: 4, rated_email: 'driver@example.test', rater_email: 'client@example.test', comment: 'Buen servicio', completed_at: null, context: 'Cliente → conductor' }],
    recent_ones: [], stats: { totalRatings: 1, oneStarCount: 0, avgOverall: 4 }, topKeywords: [], warnings: [],
  };
  const state = [data, false, '', 'bottom', { data: data.recent_ratings, total: 1, page: 1, page_size: 20 }, false, '', 0, 1, '', '', '', '', ''];
  let index = 0;
  vm.runInNewContext(source, {
    exports, console,
    require: name => {
      if (name === 'react') return { useEffect() {}, useCallback: fn => fn, useState: () => [state[index++], () => {}] };
      if (name === '@/lib/supabaseClient') return { supabase: {} };
      if (name === '@/components/Icon') return { Icon: () => null };
      return require(name);
    },
  });
  const html = renderToStaticMarkup(React.createElement(exports.default));
  assert.match(html, /Historial de viajes y servicios/);
  assert.match(html, /mínimo 3 calificaciones/);
  assert.match(html, /driver@example.test/);
  assert.match(html, /Buen servicio/);
  assert.match(html, /Fecha no disponible/);
  assert.doesNotMatch(html, /Últimos 30 días/);
});

test('fallback paginates and combines rating filters without inventing timestamps', async () => {
  const orders = Array.from({ length: 45 }, (_, id) => ({
    id: String(id).padStart(3, '0'), client_email: 'client@example.test', accepted_by: 'driver@example.test',
    driver_rating: id < 25 ? 1 : 5, driver_rating_note: 'Llegó tarde', client_rating: null,
    completed_at: id === 44 ? null : '2024-01-01T00:00:00Z',
  }));
  const { GET } = await setup({ orders });
  const summary = await GET(request('?mode=summary'));
  assert.match(summary.body.warnings[0], /migración 127/i);
  const first = await GET(request('?mode=details&score=1&role=driver&kind=viaje&search=TARDE'));
  const second = await GET(request('?mode=details&page=2&score=1&role=driver&kind=viaje&search=TARDE'));
  assert.equal(first.body.total, 25);
  assert.equal(first.body.data.length, 20);
  assert.equal(second.body.data.length, 5);
  assert.equal(new Set([...first.body.data, ...second.body.data].map(item => item.entry_id)).size, 25);
  assert.ok(second.body.data.every(item => item.rated_at === null));
  assert.equal((await GET(request('?mode=details&role=tecnico'))).body.total, 0);
});

test('RPC path forwards filters and reports unexpected database errors', async () => {
  const payload = { data: [{ entry_id: 'a', rated_at: '2025-01-01T00:00:00Z' }], total: 1, page: 2, page_size: 20 };
  const { GET, calls } = await setup({ rpcResult: { data: payload, error: null } });
  const result = await GET(request('?mode=details&page=2&score=1&role=cliente&kind=servicio&search=hola'));
  assert.equal(result.body, payload);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].rpc, 'admin_rating_details');
  assert.equal(calls[0].args.p_page, 2);
  assert.equal(calls[0].args.p_search, 'hola');
  assert.equal(calls[0].args.p_score, 1);
  const failed = await setup({ rpcResult: { data: null, error: { code: '42501', message: 'permission denied' } } });
  assert.equal((await failed.GET(request('?mode=summary'))).status, 500);
  assert.equal(failed.calls.length, 1);
  for (const query of ['?mode=bad', '?mode=details&page=0', '?mode=details&score=6', '?mode=details&role=admin', '?mode=details&kind=producto']) {
    assert.equal((await GET(request(query))).status, 400);
  }
});
