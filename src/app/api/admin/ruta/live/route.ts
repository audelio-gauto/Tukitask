import { NextResponse } from 'next/server';
import { sbAdmin, getAuthAdmin, unauthorized } from '@/lib/apiAuth';
import { DRIVER_ACTIVE_STATUSES, JOB_ACTIVE_STATUSES } from '@/lib/constants';
import { isStaleSignal } from '@/app/admin/ruta/liveStatus';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const admin = await getAuthAdmin(req);
  if (!admin) return unauthorized();

  try {
    const db = sbAdmin();
    const summaryOnly = new URL(req.url).searchParams.get('summary') === '1';

    // Get all drivers and technicians (role can be 'servicio' or 'tecnico')
    const { data: users, error: usersErr } = await db
      .from('users')
      .select('id, email, role')
      .in('role', ['driver', 'tecnico', 'servicio']);

    if (usersErr) throw usersErr;
    if (!users || users.length === 0) {
      return NextResponse.json(summaryOnly ? { en_route: 0, no_signal: 0 } : { data: [] }, {
        headers: { 'Cache-Control': 'no-store' },
      });
    }

    const emails = users.map((u: any) => u.email as string);

    // Driver locations updated in the last 60 minutes = "online"
    const cutoff = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const { data: locations, error: locationsError } = await db
      .from('driver_locations')
      .select('driver_email, lat, lng, job_id, updated_at')
      .in('driver_email', emails)
      .gte('updated_at', cutoff);
    if (locationsError) throw locationsError;

    const locationMap = new Map<string, any>();
    (locations || []).forEach((l: any) => locationMap.set(l.driver_email, l));

    // Active orders — accepted_by is the driver email
    const driverEmails = users.filter((u: any) => u.role === 'driver').map((u: any) => u.email as string);
    const tecnicoEmails = users.filter((u: any) => u.role === 'tecnico' || u.role === 'servicio').map((u: any) => u.email as string);

    const orderMap = new Map<string, any>();
    if (driverEmails.length > 0) {
      const { data: orders, error: ordersError } = await db
        .from('orders')
        .select(summaryOnly ? 'accepted_by' : 'accepted_by, pickup_lat, pickup_lng, delivery_lat, delivery_lng, pickup_address, delivery_address, status, id, is_multi_stop, stop_count, order_stops(sequence, address, lat, lng, status)')
        .in('accepted_by', driverEmails)
        .in('status', [...DRIVER_ACTIVE_STATUSES, 'at_pickup', 'awaiting_payment', 'payment_confirmed', 'picked_up']);
      if (ordersError) throw ordersError;
      (orders || []).forEach((o: any) => {
        if (o.accepted_by) orderMap.set(o.accepted_by, o);
      });
    }

    const jobMap = new Map<string, any>();
    if (tecnicoEmails.length > 0) {
      const { data: jobs, error: jobsError } = await db
        .from('tecnico_jobs')
        .select(summaryOnly ? 'tecnico_email' : 'tecnico_email, address, lat, lng, status, id')
        .in('tecnico_email', tecnicoEmails)
        .in('status', JOB_ACTIVE_STATUSES);
      if (jobsError) throw jobsError;
      (jobs || []).forEach((j: any) => {
        if (j.tecnico_email) jobMap.set(j.tecnico_email, j);
      });
    }

    if (summaryOnly) {
      const now = Date.now();
      let en_route = 0;
      let no_signal = 0;
      for (const user of users as { email: string }[]) {
        const loc = locationMap.get(user.email);
        const active = orderMap.has(user.email) || jobMap.has(user.email);
        if (active) en_route++;
        if (isStaleSignal({ online: !!loc || active, updated_at: loc?.updated_at ?? null }, now)) no_signal++;
      }
      return NextResponse.json({ en_route, no_signal }, { headers: { 'Cache-Control': 'no-store' } });
    }

    // Driver profiles (name, photo, transport)
    const { data: profiles } = await db
      .from('driver_profiles')
      .select('email, first_name, last_name, profile_photo, transport_mode, verified')
      .in('email', emails);

    const profileMap = new Map<string, any>();
    (profiles || []).forEach((p: any) => profileMap.set(p.email, p));

    const { data: tecProfiles } = await db
      .from('tecnico_settings')
      .select('email, first_name, last_name, profile_photo')
      .in('email', emails);

    (tecProfiles || []).forEach((p: any) => {
      if (!profileMap.has(p.email)) {
        profileMap.set(p.email, { ...p, transport_mode: null, verified: true });
      }
    });

    // Get ban/suspend status from Supabase Auth
    const { data: authData } = await db.auth.admin.listUsers({ perPage: 1000 });
    const banMap = new Map<string, any>();
    (authData?.users || []).forEach((u: any) => {
      const isBanned = u.banned_until && new Date(u.banned_until) > new Date();
      banMap.set((u.email || '').toLowerCase(), {
        banned: isBanned,
        banned_until: u.banned_until ?? null,
        suspended: u.app_metadata?.suspended ?? false,
      });
    });

    const data = users.map((u: any) => {
      const loc      = locationMap.get(u.email);
      const profile  = profileMap.get(u.email) || {};
      const order    = orderMap.get(u.email);
      const job      = jobMap.get(u.email);
      const banInfo  = banMap.get(u.email) || {};

      return {
        id:             u.id,
        email:          u.email,
        role:           (u.role === 'servicio' ? 'tecnico' : u.role) as string,
        name:           [profile.first_name, profile.last_name].filter(Boolean).join(' ') || u.email.split('@')[0],
        transport_mode: profile.transport_mode ?? null,
        profile_photo:  profile.profile_photo ?? null,
        verified:       profile.verified ?? false,
        // Live location
        lat:        loc?.lat ?? null,
        lng:        loc?.lng ?? null,
        updated_at: loc?.updated_at ?? null,
        online:     !!loc || !!(order || job),
        en_route:   !!(order || job),
        route_status: order?.status ?? job?.status ?? null,
        // Route A → stops → B for driver
        pickup_address: order?.pickup_address ?? null,
        delivery_address: order?.delivery_address ?? job?.address ?? null,
        pickup:      order && order.pickup_lat != null && order.pickup_lng != null
          ? { lat: order.pickup_lat, lng: order.pickup_lng, address: order.pickup_address }
          : null,
        delivery:    order && order.delivery_lat != null && order.delivery_lng != null
          ? { lat: order.delivery_lat, lng: order.delivery_lng, address: order.delivery_address }
          : null,
        is_multi_stop: order?.is_multi_stop ?? false,
        stop_count:    order?.stop_count ?? null,
        order_stops:   order?.order_stops ?? null,
        // Tecnico destination
        job_dest:   job && job.lat != null && job.lng != null
          ? { lat: job.lat, lng: job.lng, address: job.address }
          : null,
        // Status
        banned:       banInfo.banned     ?? false,
        banned_until: banInfo.banned_until ?? null,
        suspended:    banInfo.suspended  ?? false,
      };
    });

    return NextResponse.json({ data });
  } catch (err) {
    console.error('[admin/ruta/live]', err);
    return NextResponse.json({ error: 'No se pudieron cargar las rutas. Intentá nuevamente.' }, { status: 500 });
  }
}
