import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8')
const compile = source => ts.transpileModule(source, {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText

async function setup({ authenticated = true, available = true, values = {}, fail = false } = {}) {
  const increments = []
  const deletes = []
  const redis = available ? {
    async mget(...keys) {
      if (fail) throw new Error('Redis unavailable')
      return keys.map(key => values[key] ?? null)
    },
    async del(...keys) { deletes.push(...keys) },
  } : null
  const load = async path => {
    const exports = {}
    vm.runInNewContext(compile(await read(path)), {
      exports, URL, process: { env: {} }, console: { error() {} },
      require: name => {
        if (name === 'next/server') return { NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200 }) } }
        if (name.endsWith('/redis')) return { redis }
        if (name.endsWith('/metrics')) return { incrementMetric: async key => increments.push(key) }
        if (name.endsWith('/notify')) return { sendWebhook() {}, sendEmail() {} }
        if (name.endsWith('/apiAuth')) return { getAuthAdmin: async () => authenticated ? {} : null, unauthorized: () => ({ status: 401 }) }
        throw new Error(name)
      },
    })
    return exports
  }
  return {
    GET: (await load('src/app/api/admin/metrics/route.ts')).GET,
    POST: (await load('src/app/api/admin/metrics/clear/route.ts')).POST,
    increments, deletes,
  }
}

const get = (query = '') => new Request(`https://test.local/api/admin/metrics${query}`)
const clear = body => new Request('https://test.local/api/admin/metrics/clear', { method: 'POST', body })

test('panel reads all cache groups without generating alerts', async () => {
  const api = await setup({ values: {
    'metrics:cache:hit:directions': 26, 'metrics:cache:miss:directions': 137,
    'metrics:cache:hit:geocode_search': 5, 'metrics:cache:miss:geocode_search': 3,
    'alerts:directions_low_hit_ratio': 2,
  } })
  const result = await api.GET(get('?passive=1'))
  assert.equal(result.status, 200)
  assert.equal(result.body.metrics.geocode_hit, null)
  assert.equal(result.body.metrics.geocode_search_hit, 5)
  assert.equal(result.body.metrics.directions_alerts, 2)
  assert.equal(result.body.ratios.directions_ratio, '0.160')
  assert.equal(result.body.ratios.geocode_ratio, null)
  assert.equal(api.increments.length, 0)
  await api.GET(get())
  assert.deepEqual(api.increments, ['alerts:directions_low_hit_ratio'])
})

test('authentication and unavailable or invalid Redis do not look like empty metrics', async () => {
  assert.equal((await (await setup({ authenticated: false })).GET(get())).status, 401)
  for (const options of [{ available: false }, { fail: true }, { values: { 'metrics:cache:hit:geocode': 'bad' } }]) {
    assert.equal((await (await setup(options)).GET(get('?passive=1'))).status, 503)
  }
})

test('clear separates metrics and alerts, includes all map types, and rejects invalid requests', async () => {
  const metrics = await setup()
  assert.equal((await metrics.POST(clear('{"type":"metrics"}'))).status, 200)
  assert.equal(metrics.deletes.length, 12)
  assert.ok(metrics.deletes.includes('metrics:cache:hit:geocode_search'))
  assert.ok(metrics.deletes.includes('metrics:cache:set:reverse_geocode'))
  assert.ok(metrics.deletes.every(key => key.startsWith('metrics:')))
  const alerts = await setup()
  assert.equal((await alerts.POST(clear('{"type":"alerts"}'))).status, 200)
  assert.equal(alerts.deletes.length, 2)
  assert.ok(alerts.deletes.every(key => key.startsWith('alerts:')))
  const invalid = await setup()
  assert.equal((await invalid.POST(clear('{"type":"wrong"}'))).status, 400)
  assert.equal((await invalid.POST(clear('{'))).status, 400)
  assert.equal(invalid.deletes.length, 0)
  assert.equal((await (await setup({ authenticated: false })).POST(clear('{"type":"all"}'))).status, 401)
  assert.equal((await (await setup({ available: false })).POST(clear('{"type":"all"}'))).status, 500)
})

test('panel explains empty and populated cache groups instead of displaying JSON', async () => {
  const code = compile(await read('src/app/admin/metrics/MetricsLive.tsx'))
  const require = createRequire(import.meta.url)
  const state = [{
    metrics: { directions_hit: 26, directions_miss: 137, directions_set: 163, geocode_alerts: null, directions_alerts: 2 },
    ratios: { geocode_ratio: null, directions_ratio: '0.160' },
  }, '', new Date('2025-01-01T00:00:00Z'), 0]
  let index = 0
  const exports = {}
  vm.runInNewContext(code, { exports, require: name => {
    if (name === 'react') return { useEffect() {}, useState: () => [state[index++], () => {}] }
    if (name === '@/lib/supabaseClient') return { supabase: {} }
    if (name === './Controls') return { __esModule: true, default: () => null }
    return require(name)
  } })
  const html = renderToStaticMarkup(React.createElement(exports.default))
  assert.match(html, /16\.0%/)
  assert.match(html, /Sin registros/)
  assert.match(html, /Búsqueda de lugares/)
  assert.match(html, /cada 15 segundos/)
  assert.doesNotMatch(html, /directions_hit/)
})

test('map cache returns both automatically decoded and legacy JSON results as hits', async () => {
  const require = createRequire(import.meta.url)
  const code = compile(await read('src/lib/maps/provider.server.ts'))
  for (const asString of [false, true]) {
    const expected = [{ lat: 1, lng: 2, display_name: 'Lugar' }]
    const increments = []
    const exports = {}
    vm.runInNewContext(code, {
      exports, process: { env: {} }, console,
      require: name => {
        if (name === 'crypto') return { __esModule: true, default: require('crypto') }
        if (name === '../redis') return { redis: { get: async () => asString ? JSON.stringify(expected) : expected } }
        if (name === '../metrics') return { incrementMetric: async key => increments.push(key) }
        if (name === '../supabaseServer') return { supabaseServer: {} }
        if (name.startsWith('./providers/')) return {}
        return require(name)
      },
    })
    const result = await exports.geocodeSearch('Lugar')
    assert.equal(JSON.stringify(result), JSON.stringify(expected))
    assert.equal(result[0].display_name, 'Lugar')
    assert.deepEqual(increments, ['metrics:cache:hit:geocode_search'])
  }
})
