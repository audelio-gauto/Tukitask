import { NextResponse } from 'next/server'
import { redis } from '../../../../../lib/redis'
import { getAuthAdmin, unauthorized } from '../../../../../lib/apiAuth'

export async function POST(req: Request) {
  const admin = await getAuthAdmin(req);
  const staticToken = process.env.ADMIN_METRICS_TOKEN || '';
  const authHeader = req.headers.get('authorization') || '';
  const isStaticToken = staticToken && authHeader === `Bearer ${staticToken}`;
  if (!admin && !isStaticToken) return unauthorized();

  let body: { type?: string }
  try { body = await req.json() } catch {
    return NextResponse.json({ error: 'Solicitud inválida.' }, { status: 400 })
  }
  const type = body?.type ?? 'all'
  if (type !== 'all' && type !== 'metrics' && type !== 'alerts') {
    return NextResponse.json({ error: 'Tipo de limpieza inválido.' }, { status: 400 })
  }

  const keysMetrics = [
    'metrics:cache:hit:geocode',
    'metrics:cache:miss:geocode',
    'metrics:cache:set:geocode',
    'metrics:cache:hit:directions',
    'metrics:cache:miss:directions',
    'metrics:cache:set:directions',
    'metrics:cache:hit:geocode_search',
    'metrics:cache:miss:geocode_search',
    'metrics:cache:set:geocode_search',
    'metrics:cache:hit:reverse_geocode',
    'metrics:cache:miss:reverse_geocode',
    'metrics:cache:set:reverse_geocode',
  ]
  const keysAlerts = [
    'alerts:geocode_low_hit_ratio',
    'alerts:directions_low_hit_ratio',
  ]

  try {
    if (!redis) return NextResponse.json({ error: 'no_redis' }, { status: 500 })
    const toDel: string[] = []
    if (type === 'all' || type === 'metrics') toDel.push(...keysMetrics)
    if (type === 'all' || type === 'alerts') toDel.push(...keysAlerts)
    if (toDel.length > 0) await redis.del(...toDel)
    return NextResponse.json({ ok: true, deleted: toDel })
  } catch (err) {
    console.error('clear metrics error', err)
    return NextResponse.json({ error: 'internal' }, { status: 500 })
  }
}
