import { NextResponse } from 'next/server';
import { serverError } from '@/lib/apiError';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { getAuthUser, unauthorized } from '@/lib/apiAuth';

export const dynamic = 'force-dynamic';

// Lazy proxy — createClient is only called on first request, never at build time
let _sb: SupabaseClient | null = null;
const sb = new Proxy({} as SupabaseClient, {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  get(_t, p) { _sb ??= createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!); return (_sb as any)[p]; },
});

function missingCaptureColumns(error: { code?: string; message?: string } | null) {
  return !!error && (error.code === '42703' || error.code === 'PGRST204')
    && /captured_at|accuracy_meters/.test(error.message ?? '');
}

// GET /api/driver-location?job_id=X  → { lat, lng, updated_at } | null
// Requires auth: caller must be the driver themselves, or a client with an active job assigned to that driver.
export async function GET(req: Request) {
  const caller = await getAuthUser(req);
  if (!caller) return unauthorized();

  try {
    const url     = new URL(req.url);
    const jobId   = url.searchParams.get('job_id');
    const orderId = url.searchParams.get('order_id');
    const email   = (url.searchParams.get('email') || '').toLowerCase();

    // ── Fetch by order_id — client can see driver location for their active order ──
    if (orderId) {
      const { data: order } = await sb
        .from('orders')
        .select('accepted_by, client_email')
        .eq('id', orderId)
        .maybeSingle();
      if (!order?.accepted_by) return NextResponse.json(null);
      const isDriver = order.accepted_by.toLowerCase() === caller.email;
      const isClient = order.client_email?.toLowerCase() === caller.email;
      if (!isDriver && !isClient) return unauthorized('No autorizado');
      let { data: loc, error } = await sb
        .from('driver_locations')
        .select('lat, lng, updated_at, captured_at, accuracy_meters')
        .eq('driver_email', order.accepted_by)
        .maybeSingle();
      if (missingCaptureColumns(error)) {
        const legacy = await sb.from('driver_locations').select('lat, lng, updated_at')
          .eq('driver_email', order.accepted_by).maybeSingle();
        loc = legacy.data ? { ...legacy.data, captured_at: null, accuracy_meters: null } : null;
        error = legacy.error;
      }
      if (error) return serverError(error, 'driver-location');
      return NextResponse.json(loc ?? null);
    }

    if (jobId) {
      // Verify the caller is the assigned driver or the client of this job
      const { data: job } = await sb
        .from('tecnico_jobs')
        .select('tecnico_email, client_email')
        .eq('id', jobId)
        .maybeSingle();

      if (!job?.tecnico_email) return NextResponse.json(null);

      const isDriver = job.tecnico_email.toLowerCase() === caller.email;
      const isClient = job.client_email?.toLowerCase() === caller.email;
      if (!isDriver && !isClient) return unauthorized('No autorizado para ver esta ubicación');

      const { data: loc } = await sb
        .from('driver_locations')
        .select('lat, lng, updated_at')
        .eq('driver_email', job.tecnico_email)
        .maybeSingle();

      return NextResponse.json(loc ?? null);
    }

    if (email) {
      // Only the driver themselves can query their own location by email
      if (email !== caller.email) return unauthorized('Solo podés consultar tu propia ubicación');

      const { data: loc } = await sb
        .from('driver_locations')
        .select('lat, lng, updated_at, job_id')
        .eq('driver_email', email)
        .maybeSingle();
      return NextResponse.json(loc ?? null);
    }

    return NextResponse.json({ error: 'Missing job_id or email' }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

// POST /api/driver-location  body: { job_id, lat, lng }
// driver_email is always taken from the auth token — body value ignored.
export async function POST(req: Request) {
  const user = await getAuthUser(req);
  if (!user) return unauthorized();

  try {
    const body = await req.json();
    const { job_id, lat, lng, captured_at, accuracy_meters } = body || {};

    if (lat == null || lng == null) {
      return NextResponse.json({ error: 'Missing fields: lat, lng' }, { status: 400 });
    }

    const latN = Number(lat);
    const lngN = Number(lng);
    if (!isFinite(latN) || !isFinite(lngN) || latN < -90 || latN > 90 || lngN < -180 || lngN > 180) {
      return NextResponse.json({ error: 'Invalid coordinates' }, { status: 400 });
    }

    const capturedMs = captured_at == null ? null : Number(captured_at);
    if (capturedMs !== null && (!Number.isFinite(capturedMs) || capturedMs <= 0 || capturedMs > Date.now() + 30_000)) {
      return NextResponse.json({ error: 'Invalid capture time' }, { status: 400 });
    }
    const accuracy = accuracy_meters == null ? null : Number(accuracy_meters);
    if (accuracy !== null && (!Number.isFinite(accuracy) || accuracy < 0)) {
      return NextResponse.json({ error: 'Invalid accuracy' }, { status: 400 });
    }
    const location = {
      driver_email: user.email,
      job_id: job_id ?? null,
      lat: latN,
      lng: lngN,
      updated_at: new Date().toISOString(),
    };
    let { error } = await sb
      .from('driver_locations')
      .upsert(
        {
          ...location,
          captured_at: capturedMs === null ? null : new Date(capturedMs).toISOString(),
          accuracy_meters: accuracy,
        },
        { onConflict: 'driver_email' }
      );
    if (missingCaptureColumns(error)) {
      ({ error } = await sb.from('driver_locations').upsert(location, { onConflict: 'driver_email' }));
    }

    if (error) return serverError(error);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
