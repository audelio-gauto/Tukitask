'use client'
import { useState } from 'react'
import { supabase } from '@/lib/supabaseClient'

export default function MetricsControls({ onCleared }: { onCleared: () => void }) {
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)

  async function clear(type: 'metrics' | 'alerts') {
    const label = type === 'metrics' ? 'los contadores de métricas' : 'los contadores de alertas'
    if (!window.confirm(`¿Eliminar ${label}? Esta acción no se puede deshacer.`)) return
    setBusy(true)
    setStatus('')
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.access_token) throw new Error('La sesión no está disponible.')
      const res = await fetch('/api/admin/metrics/clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ type }),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(typeof json?.error === 'string' ? json.error : 'No se pudieron limpiar los contadores.')
      setStatus(`Se eliminaron ${label}.`)
      onCleared()
    } catch (error) {
      console.error('[admin/metrics] Error al limpiar:', error)
      setStatus(error instanceof Error ? error.message : 'No se pudieron limpiar los contadores.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={() => void clear('metrics')} className="px-3 py-2 bg-red-600 text-white rounded disabled:opacity-50">Limpiar métricas</button>
        <button type="button" disabled={busy} onClick={() => void clear('alerts')} className="px-3 py-2 bg-yellow-700 text-white rounded disabled:opacity-50">Limpiar alertas</button>
      </div>
      {status && <p role="status" className="mt-2 text-sm text-gray-700">{status}</p>}
    </div>
  )
}
