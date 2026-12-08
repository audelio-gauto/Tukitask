import { NextResponse } from 'next/server'
import { incrementMetric } from '../../../../lib/metrics'
import { redis } from '../../../../lib/redis'
import { sendWebhook, sendEmail } from '../../../../lib/notify'
import { getAuthAdmin, unauthorized } from '../../../../lib/apiAuth'

export async function GET(req: Request) {
  // Requiere admin autenticado (JWT) O token estático de servidor
  const admin = await getAuthAdmin(req);
  const staticToken = process.env.ADMIN_METRICS_TOKEN || '';
  const authHeader = req.headers.get('authorization') || '';
  const isStaticToken = staticToken && authHeader === `Bearer ${staticToken}`;
  if (!admin && !isStaticToken) return unauthorized();

  // keys we track
  const keys = {
    geocode_hit: 'metrics:cache:hit:geocode',
    geocode_miss: 'metrics:cache:miss:geocode',
    geocode_set: 'metrics:cache:set:geocode',
    directions_hit: 'metrics:cache:hit:directions',
    directions_miss: 'metrics:cache:miss:directions',
    directions_set: 'metrics:cache:set:directions',
    geocode_search_hit: 'metrics:cache:hit:geocode_search',
    geocode_search_miss: 'metrics:cache:miss:geocode_search',
    geocode_search_set: 'metrics:cache:set:geocode_search',
    reverse_geocode_hit: 'metrics:cache:hit:reverse_geocode',
    reverse_geocode_miss: 'metrics:cache:miss:reverse_geocode',
    reverse_geocode_set: 'metrics:cache:set:reverse_geocode',
    geocode_alerts: 'alerts:geocode_low_hit_ratio',
    directions_alerts: 'alerts:directions_low_hit_ratio',
  }

  const out: Record<string, number | null> = {}
  if (!redis) return NextResponse.json({ error: 'El servicio de métricas no está configurado.' }, { status: 503 })
  try {
    const entries = Object.entries(keys)
    const values = await redis.mget<unknown[]>(...entries.map(([, key]) => key))
    if (values.length !== entries.length) throw new Error('Respuesta de Redis incompleta')
    for (const [index, [name]] of entries.entries()) {
      const value = values[index]
      if (value === null) { out[name] = null; continue }
      const count = Number(value)
      if (!Number.isSafeInteger(count) || count < 0) throw new Error(`Contador inválido: ${name}`)
      out[name] = count
    }
  } catch (error) {
    console.error('[admin/metrics] Error al consultar métricas:', error)
    return NextResponse.json({ error: 'No se pudieron consultar las métricas.' }, { status: 503 })
  }

  // compute simple hit ratios when possible
  const gh = out.geocode_hit ?? 0
  const gm = out.geocode_miss ?? 0
  const dh = out.directions_hit ?? 0
  const dm = out.directions_miss ?? 0
  const geocode_ratio = gh + gm > 0 ? (gh / (gh + gm)).toFixed(3) : null
  const directions_ratio = dh + dm > 0 ? (dh / (dh + dm)).toFixed(3) : null

  // Alerting: increment alert counters when ratio below thresholds
  try {
    const geoThreshold = Number(process.env.ADMIN_ALERT_GEOCODE_HIT_RATIO ?? 0.5)
    const dirThreshold = Number(process.env.ADMIN_ALERT_DIRECTIONS_HIT_RATIO ?? 0.5)
    const passive = new URL(req.url).searchParams.get('passive') === '1'
    if (!passive && geocode_ratio !== null && Number(geocode_ratio) < geoThreshold) {
      await incrementMetric('alerts:geocode_low_hit_ratio')
      // notify via webhook if configured
      try {
        const hook = process.env.ADMIN_ALERT_WEBHOOK_URL || ''
        if (hook) await sendWebhook(hook, { type: 'geocode_low_hit_ratio', ratio: geocode_ratio, timestamp: Date.now() })
        // also send email if configured
        const emailTo = process.env.ADMIN_ALERT_EMAIL_TO || ''
        if (emailTo) await sendEmail('Tukitask alert: geocode low hit ratio', `Geocode hit ratio low: ${geocode_ratio}`)
      } catch (e) { console.error('[admin/metrics] Error al notificar geocodificación:', e) }
    }
    if (!passive && directions_ratio !== null && Number(directions_ratio) < dirThreshold) {
      await incrementMetric('alerts:directions_low_hit_ratio')
      try {
        const hook = process.env.ADMIN_ALERT_WEBHOOK_URL || ''
        if (hook) await sendWebhook(hook, { type: 'directions_low_hit_ratio', ratio: directions_ratio, timestamp: Date.now() })
        const emailTo = process.env.ADMIN_ALERT_EMAIL_TO || ''
        if (emailTo) await sendEmail('Tukitask alert: directions low hit ratio', `Directions hit ratio low: ${directions_ratio}`)
      } catch (e) { console.error('[admin/metrics] Error al notificar rutas:', e) }
    }
  } catch (e) {
    console.error('[admin/metrics] Error al evaluar alertas:', e)
  }

  return NextResponse.json({ metrics: out, ratios: { geocode_ratio, directions_ratio } }, { headers: { 'Cache-Control': 'no-store' } })
}
