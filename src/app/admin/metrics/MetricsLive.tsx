'use client'
import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabaseClient'
import MetricsControls from './Controls'

type MetricsResp = {
  metrics: Record<string, number | null>
  ratios: { geocode_ratio: string | null, directions_ratio: string | null }
}

const groups = [
  { key: 'geocode', title: 'Geocodificación directa' },
  { key: 'geocode_search', title: 'Búsqueda de lugares' },
  { key: 'reverse_geocode', title: 'Geocodificación inversa' },
  { key: 'directions', title: 'Rutas' },
] as const

export default function MetricsLive() {
  const [data, setData] = useState<MetricsResp | null>(null)
  const [error, setError] = useState('')
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null)
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    let pending = false
    async function fetchMetrics() {
      if (pending) return
      pending = true
      try {
        const { data: { session } } = await supabase.auth.getSession()
        if (controller.signal.aborted) return
        if (!session?.access_token) throw new Error('La sesión no está disponible.')
        const res = await fetch('/api/admin/metrics?passive=1', {
          headers: { Authorization: `Bearer ${session.access_token}` },
          cache: 'no-store',
          signal: controller.signal,
        })
        const json = await res.json()
        if (!res.ok) throw new Error(typeof json?.error === 'string' ? json.error : 'No se pudieron cargar las métricas.')
        if (!json?.metrics || !json?.ratios || ['geocode_alerts', 'directions_alerts'].some(key => {
          const value = json.metrics[key]
          return value !== null && (!Number.isSafeInteger(value) || value < 0)
        }) || groups.some(({ key }) =>
          ['hit', 'miss', 'set'].some(suffix => {
            const value = json.metrics[`${key}_${suffix}`]
            return value !== null && (!Number.isSafeInteger(value) || value < 0)
          }))) throw new Error('La respuesta de métricas no es válida.')
        if (controller.signal.aborted) return
        setData(json)
        setUpdatedAt(new Date())
        setError('')
      } catch (err) {
        if (controller.signal.aborted) return
        console.error('[admin/metrics] Error al cargar:', err)
        setError(err instanceof Error ? err.message : 'No se pudieron cargar las métricas.')
      } finally {
        pending = false
      }
    }
    void fetchMetrics()
    const id = setInterval(() => void fetchMetrics(), 15_000)
    return () => { controller.abort(); clearInterval(id) }
  }, [refresh])

  return (
    <div className="p-4 bg-white rounded shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-4 mb-5">
        <div>
          <h2 className="text-sm font-semibold text-gray-800">Caché de mapas</h2>
          <p className="text-xs text-gray-600">Actualización automática cada 15 segundos.</p>
          {updatedAt && <p className="text-xs text-gray-600">Última actualización: {updatedAt.toLocaleTimeString('es-PY')}</p>}
        </div>
        <MetricsControls onCleared={() => { setData(null); setUpdatedAt(null); setRefresh(value => value + 1) }} />
      </div>
      {error && <div role="alert" className="mb-4 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">
        {error} {data && 'Se muestran los últimos datos disponibles.'}{' '}
        <button type="button" className="font-semibold underline" onClick={() => setRefresh(value => value + 1)}>Reintentar</button>
      </div>}
      {!data ? !error && <p role="status" className="text-sm text-gray-600">Cargando métricas...</p> : (
        <>
          <p className="mb-3 text-xs text-gray-600">Contadores acumulados desde la última limpieza. Sin registros no significa un error.</p>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {groups.map(({ key, title }) => {
              const hit = data.metrics[`${key}_hit`] ?? 0
              const miss = data.metrics[`${key}_miss`] ?? 0
              const total = hit + miss
              return <section key={key} className="rounded border border-gray-200 p-3">
                <h3 className="font-semibold text-sm text-gray-800">{title}</h3>
                <p className="mt-2 text-xl font-bold text-gray-900">{total ? `${(hit * 100 / total).toFixed(1)}%` : 'Sin registros'}</p>
                <p className="text-xs text-gray-600">Consultas resueltas desde caché</p>
                <dl className="mt-3 space-y-1 text-xs text-gray-700">
                  <div className="flex justify-between"><dt>Aciertos</dt><dd>{hit}</dd></div>
                  <div className="flex justify-between"><dt>Sin coincidencia</dt><dd>{miss}</dd></div>
                  <div className="flex justify-between"><dt>Resultados guardados</dt><dd>{data.metrics[`${key}_set`] ?? 0}</dd></div>
                </dl>
              </section>
            })}
          </div>
          <p className="mt-4 text-xs text-gray-600">Alertas registradas: geocodificación directa {data.metrics.geocode_alerts ?? 0} · rutas {data.metrics.directions_alerts ?? 0}. Consultar este panel no genera alertas.</p>
        </>
      )}
    </div>
  )
}
