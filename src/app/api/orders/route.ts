import { after, NextResponse } from 'next/server';
import { serverError } from '@/lib/apiError';
import { getAuthUser, sbAdmin, unauthorized, forbidden } from '@/lib/apiAuth';
import { cacheDel } from '@/lib/cache';
import { emitNotification, emitNotificationBulk } from '@/lib/notificationEmitter';
import { allowRequest } from '@/lib/rateLimit';
import { FINISH_TOLERANCE_M, FINISH_REQUEST_TIMEOUT_MS, roadKm } from '@/lib/tripFinish';
import { buildDocumentSummary, type DocumentLike } from '@/lib/documentPolicy';
import { signOrderProofs } from '@/lib/privateStorage';

// Saldo mínimo para poder ver pedidos disponibles.
// 0 = solo bloquear si saldo negativo. Sube este valor para exigir depósito previo.
// Configurable via env var DRIVER_MIN_WALLET_BALANCE (en Gs.)
const MIN_WALLET_BALANCE = Number(process.env.DRIVER_MIN_WALLET_BALANCE ?? 0);

// GET: Listar pedidos — abierto (scoped por email de query param)
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const clientEmail = searchParams.get('client_email');
  const driverEmail = searchParams.get('driver_email');
  const history = searchParams.get('history');
  const orderId = searchParams.get('id');
  const db = sbAdmin();

  // ── Single order by ID (client or driver tracking) ───────────────────────
  if (orderId) {
    const user = await getAuthUser(req);
    if (!user) return unauthorized();
    const { data: order, error } = await db
      .from('orders')
      .select('*, order_stops(*)')
      .eq('id', orderId)
      .maybeSingle();
    if (error) return serverError(error);
    if (!order) return NextResponse.json({ error: 'not_found' }, { status: 404 });
    // Security: only the client or the assigned driver may fetch
    const isClient = order.client_email?.toLowerCase() === user.email;
    const isDriver = order.accepted_by?.toLowerCase() === user.email;
    if (!isClient && !isDriver) return forbidden('No autorizado');

    // Enrich with driver name/photo for client tracking view
    let driver_name: string | null = null;
    let driver_photo: string | null = null;
    let driver_avg_rating: number | null = null;
    if (order.accepted_by) {
      const { data: dp } = await db
        .from('driver_profiles')
        .select('first_name, last_name, profile_photo, avg_rating')
        .eq('email', order.accepted_by)
        .maybeSingle();
      if (dp) {
        driver_name = [dp.first_name, dp.last_name].filter(Boolean).join(' ') || null;
        driver_photo = dp.profile_photo ?? null;
        driver_avg_rating = dp.avg_rating ?? null;
      }
    }
    // Last-resort fallback: use email prefix so client never sees null
    if (!driver_name && order.accepted_by) {
      driver_name = order.accepted_by.split('@')[0];
    }
    try {
      return NextResponse.json(await signOrderProofs(db, { ...order, driver_name, driver_photo, driver_avg_rating }));
    } catch (error) {
      return serverError(error, 'orders proof');
    }
  }

  let query = db
    .from('orders')
    .select('*, order_stops(*)')
    .order('created_at', { ascending: false })
    .limit(200);

  if (clientEmail) {
    // Ownership check: only the authenticated client can see their own orders
    const user = await getAuthUser(req);
    if (!user || user.email !== clientEmail) return unauthorized();
    query = query.eq('client_email', clientEmail);
  } else if (driverEmail && searchParams.get('only_failed') === 'true') {
    // Ownership check: only the authenticated driver can see their own orders
    const user = await getAuthUser(req);
    if (!user || user.email !== driverEmail) return unauthorized();
    query = query.eq('accepted_by', driverEmail).in('status', ['failed', 'return_rejected']);
  } else if (driverEmail && history === 'true') {
    const user = await getAuthUser(req);
    if (!user || user.email !== driverEmail) return unauthorized();
    // Optimized history query: no order_stops JOIN, specific columns, date filter
    const since = searchParams.get('since');
    let histQ = db.from('orders')
      .select('id, status, created_at, completed_at, offer, suggested_price, accepted_by, client_email, client_name, client_photo, client_rating, delivery_address, pickup_address')
      .eq('accepted_by', driverEmail)
      .in('status', ['delivered', 'commission_charged', 'client_confirmed', 'failed', 'cancelled', 'returned', 'return_rejected'])
      .order('created_at', { ascending: false })
      .limit(500);
    if (since) histQ = histQ.gte('created_at', since);
    const { data: histData, error: histErr } = await histQ;
    if (histErr) return serverError(histErr);
    return NextResponse.json(histData ?? []);
  } else if (driverEmail) {
    const user = await getAuthUser(req);
    if (!user || user.email !== driverEmail) return unauthorized();
    query = query.eq('accepted_by', driverEmail).in('status', ['accepted', 'awaiting_payment', 'payment_confirmed', 'picking_up', 'at_pickup', 'in_transit', 'returning', 'driver_returning', 'return_delivered', 'return_rejected', 'cancelled']);
  } else {
    // Pedidos disponibles para drivers — requiere auth + rol de conductor
    const user = await getAuthUser(req);
    if (!user) return unauthorized();

    const { data: roleRow } = await db
      .from('users')
      .select('role')
      .eq('email', user.email)
      .maybeSingle();
    const role = (roleRow as { role?: string } | null)?.role ?? '';
    if (!['driver', 'admin', 'super_admin', 'owner'].includes(role)) {
      return forbidden('Solo conductores pueden ver solicitudes de envío');
    }

    // Verificar saldo de billetera
    const { data: wallet } = await db
      .from('driver_wallets')
      .select('balance')
      .eq('driver_email', user.email)
      .maybeSingle();
    const balance = Number(wallet?.balance ?? 0);
    if (balance < MIN_WALLET_BALANCE) {
      return NextResponse.json({ error: 'saldo_insuficiente', balance }, { status: 402 });
    }

    // Fetch driver profile + approved doc types for server-side filtering
    const { data: dProf, error: profileError } = await db
      .from('driver_profiles')
      .select('service_filters, accepting_orders')
      .eq('email', user.email)
      .maybeSingle();
    if (profileError) return serverError(profileError, 'orders driver profile');
    if (dProf?.accepting_orders === false) return NextResponse.json([]);
    const sf = (dProf?.service_filters as Record<string, boolean> | null) ?? {};

    // Compute which vehicle types the driver has fully approved docs for.
    // Se usa la política compartida para exigir documentos vigentes, no sólo
    // que alguna vez hayan sido aprobados.
    const { data: driverDocs } = await db
      .from('driver_documents')
      .select('doc_type, status, expires_at')
      .eq('driver_email', user.email)
      .eq('role', 'driver');
    const docSummary = buildDocumentSummary('driver', (driverDocs || []) as DocumentLike[], {
      evaluateAllVehicles: true,
    });
    const approvedVts = new Set(
      docSummary.vehicles.filter(v => v.operational).map(v => v.type),
    );

    const FILTER_MAP: Record<string, string> = { moto: 'moto_envios', auto: 'auto_envios', moto_carro: 'moto_carro_fletes', camion: 'camion_fletes' };
    const VT_MAP: Record<string, string> = { moto: 'moto', auto: 'auto', motocarro: 'moto_carro', camion2t: 'camion' };
    // Compute the set of order vehicle_type values this driver can serve
    const allowedOrderVts = new Set<string>();
    for (const [orderVt, driverVt] of Object.entries(VT_MAP)) {
      if (!approvedVts.has(driverVt)) continue;
      const fk = FILTER_MAP[driverVt];
      if (fk && sf[fk] === false) continue;
      allowedOrderVts.add(orderVt);
    }

    const refreshFeed = searchParams.get('refresh') === '1' || searchParams.get('refresh') === 'true';
    if (refreshFeed) {
      await db.rpc('refresh_driver_feed', { p_driver_email: user.email });
    }

    const { data: feedRows, error: feedErr } = await db
      .from('driver_feed')
      .select('order_id')
      .eq('driver_email', user.email)
      .order('matched_at', { ascending: false })
      .limit(100);
    if (feedErr) return serverError(feedErr);

    const feedIds = (feedRows ?? []).map((r: { order_id: string }) => r.order_id).filter(Boolean);

    // If feed has entries use them; otherwise show all pending (driver has no GPS location yet)
    if (feedIds.length > 0) {
      query = query.in('id', feedIds);
    }
    // Con rango amplio entran muchos pedidos viejos sin atender: solo los de las últimas 3 h
    const recentSince = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
    query = query.in('status', ['pending', 'negotiating']).or(`created_at.gte.${recentSince},date_scheduled.not.is.null`).limit(100);
    const { data: fetched, error: qErr } = await query;
    if (qErr) return serverError(qErr);

    // Enrich with client profile info
    const raw = ((fetched || []) as Record<string, unknown>[]).filter(o => o.order_type !== 'mandadito');
    const emails = [...new Set(raw.map(o => o.client_email as string).filter(Boolean))];
    const profileMap: Record<string, { photo_url: string | null; avg_rating: number | null; is_verified: boolean }> = {};
    const orderCountMap: Record<string, number> = {};
    if (emails.length > 0) {
      const [profilesRes, countRes] = await Promise.all([
        db.from('client_profiles').select('email, photo_url, avg_rating, is_verified').in('email', emails),
        db.from('orders').select('client_email').in('client_email', emails).in('status', ['delivered', 'commission_charged', 'client_confirmed', 'cancelled', 'failed', 'returned']),
      ]);
      if (!profilesRes.error) {
        (profilesRes.data ?? []).forEach((p: { email: string; photo_url: string | null; avg_rating: number | null; is_verified: boolean | null }) => {
          profileMap[p.email] = { photo_url: p.photo_url ?? null, avg_rating: p.avg_rating != null ? Number(p.avg_rating) : null, is_verified: p.is_verified === true };
        });
      } else {
        const { data: fallback } = await db.from('client_profiles').select('email, photo_url, avg_rating').in('email', emails);
        (fallback ?? []).forEach((p: { email: string; photo_url: string | null; avg_rating: number | null }) => {
          profileMap[p.email] = { photo_url: p.photo_url ?? null, avg_rating: p.avg_rating != null ? Number(p.avg_rating) : null, is_verified: false };
        });
      }
      if (!countRes.error) {
        (countRes.data ?? []).forEach((r: { client_email: string }) => {
          orderCountMap[r.client_email] = (orderCountMap[r.client_email] ?? 0) + 1;
        });
      }
    }
    const allOrders = raw.map(o => ({
      ...o,
      client_photo:        profileMap[o.client_email as string]?.photo_url  ?? o.client_photo  ?? null,
      client_avg_rating:   profileMap[o.client_email as string]?.avg_rating ?? o.client_avg_rating ?? null,
      client_is_verified:  profileMap[o.client_email as string]?.is_verified ?? false,
      client_total_orders: orderCountMap[o.client_email as string] ?? 0,
    }));

    // Server-side filter: vehicle type + service_filters + docs
    // New drivers with zero approved vehicle types can browse all orders
    // (acceptance is still enforced at offer POST time via doc check)
    const filtered = allOrders.filter(o => {
      if (approvedVts.size === 0) return true; // cold-start: let new drivers see work
      const ovt = ((o as Record<string, unknown>).vehicle_type as string) || '';
      if (ovt && !allowedOrderVts.has(ovt)) return false;
      return true;
    });

    return NextResponse.json(filtered);
  }

  const { data, error } = await query;
  if (error) return serverError(error);

  // For client history — enrich with driver info from driver_profiles
  if (clientEmail && data) {
    const driverEmails = [...new Set(
      (data as Record<string, unknown>[]).map(o => o.accepted_by as string).filter(Boolean)
    )];
    const driverMap: Record<string, { name: string; photo: string | null; avg_rating: number | null; total_ratings: number | null }> = {};
    if (driverEmails.length > 0) {
      const { data: profiles } = await db
        .from('driver_profiles')
        .select('email, first_name, last_name, profile_photo, avg_rating, total_ratings')
        .in('email', driverEmails);
      (profiles ?? []).forEach((p: { email: string; first_name: string | null; last_name: string | null; profile_photo: string | null; avg_rating: number | null; total_ratings: number | null }) => {
        const name = [p.first_name, p.last_name].filter(Boolean).join(' ') || p.email.split('@')[0];
        driverMap[p.email] = { name, photo: p.profile_photo ?? null, avg_rating: p.avg_rating != null ? Number(p.avg_rating) : null, total_ratings: p.total_ratings != null ? Number(p.total_ratings) : null };
      });
    }
    const enriched = (data as Array<Record<string, unknown> & { payment_proof_url?: string | null; delivery_photo_url?: string | null }>).map(o => ({
      ...o,
      driver_email: o.accepted_by ?? null,
      driver_name: (o.accepted_by && driverMap[o.accepted_by as string]?.name) ? driverMap[o.accepted_by as string].name : (o.driver_name ?? null),
      driver_photo: (o.accepted_by && driverMap[o.accepted_by as string]?.photo) ? driverMap[o.accepted_by as string].photo : (o.driver_photo ?? null),
      driver_avg_rating: (o.accepted_by && driverMap[o.accepted_by as string]?.avg_rating != null) ? driverMap[o.accepted_by as string].avg_rating : null,
      driver_total_ratings: (o.accepted_by && driverMap[o.accepted_by as string]?.total_ratings != null) ? driverMap[o.accepted_by as string].total_ratings : null,
    }));
    try {
      return NextResponse.json(await Promise.all(enriched.map(o => signOrderProofs(db, o))));
    } catch (error) {
      return serverError(error, 'orders proof');
    }
  }

  // Mandaditos retirados: los que quedaron en curso no se muestran al driver
  if (driverEmail && Array.isArray(data)) {
    try {
      const active = (data as Array<Record<string, unknown> & { payment_proof_url?: string | null; delivery_photo_url?: string | null }>).filter(o => o.order_type !== 'mandadito');
      return NextResponse.json(await Promise.all(active.map(o => signOrderProofs(db, o))));
    } catch (error) {
      return serverError(error, 'orders proof');
    }
  }
  return NextResponse.json(data);
}

// POST: Crear pedido — requiere auth; client_email se fuerza desde el token
export async function POST(req: Request) {
  const user = await getAuthUser(req);
  if (!user) return unauthorized();

  // Rate limit: 15 pedidos por 5 minutos por usuario (evita flood del feed de drivers)
  const allowed = await allowRequest(`rl:orders:post:${user.email}`, 15, 300);
  if (!allowed) return NextResponse.json({ error: 'Demasiados pedidos en poco tiempo. Esperá un momento.' }, { status: 429 });

  const body = await req.json();

  // Servicio de mandaditos retirado: no se aceptan pedidos nuevos
  if (body?.order_type === 'mandadito') {
    return NextResponse.json({ error: 'El servicio de mandaditos ya no está disponible' }, { status: 400 });
  }

  // Validate price bounds (en Gs.) — configurable via env vars
  const MIN_PRICE = Number(process.env.ORDER_MIN_PRICE ?? 1000);      // default 1.000 Gs.
  const MAX_PRICE = Number(process.env.ORDER_MAX_PRICE ?? 50_000_000); // default 50.000.000 Gs.
  const price = Number(body.suggested_price ?? body.client_initial_price ?? body.offer_price ?? 0);
  if (price !== 0 && (price < MIN_PRICE || price > MAX_PRICE)) {
    return NextResponse.json(
      { error: `El precio debe estar entre ${MIN_PRICE.toLocaleString()} y ${MAX_PRICE.toLocaleString()} Gs.` },
      { status: 400 }
    );
  }

  // Whitelist de tipos de vehículo permitidos
  const ALLOWED_VEHICLE_TYPES = ['moto', 'auto', 'motocarro', 'camion', 'moto_carro', 'camion2t'];
  if (body.vehicle_type && !ALLOWED_VEHICLE_TYPES.includes(String(body.vehicle_type))) {
    return NextResponse.json(
      { error: `Tipo de vehículo inválido. Permitidos: ${ALLOWED_VEHICLE_TYPES.join(', ')}` },
      { status: 400 }
    );
  }
  const db = sbAdmin();

  // Extract stops array before inserting — they go to order_stops table
  const { stops, order_type, shopping_list, max_budget } = body as {
    stops?: Array<{
      address: string;
      lat?: string | number;
      lng?: string | number;
      receiver_contact?: string;
      receiver_phone?: string;
      description?: string;
    }>;
    order_type?: string;
    shopping_list?: string | null;
    max_budget?: number | null;
    [key: string]: unknown;
  };

  const isMultiStop = Array.isArray(stops) && stops.length > 1;

  if (Array.isArray(stops) && stops.length > 20) {
    return NextResponse.json({ error: 'Máximo 20 paradas permitidas' }, { status: 400 });
  }

  // Whitelist: only these fields may be set by the client. Identity, status,
  // PINs, assignment and payment fields are never accepted from the body.
  const str = (v: unknown, max = 500): string | null =>
    typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
  const num = (v: unknown): number | null => {
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const safeBody: Record<string, unknown> = {
    client_email: user.email,
    client_name:            str(body.client_name, 120),
    client_photo:           str(body.client_photo, 1000),
    client_avg_rating:      num(body.client_avg_rating),
    order_type:             order_type || 'envio',
    pickup_address:         str(body.pickup_address, 500),
    pickup_lat:             num(body.pickup_lat),
    pickup_lng:             num(body.pickup_lng),
    delivery_address:       str(body.delivery_address, 500),
    delivery_lat:           num(body.delivery_lat),
    delivery_lng:           num(body.delivery_lng),
    receiver_contact:       str(body.receiver_contact, 120),
    receiver_phone:         str(body.receiver_phone, 40),
    sender_contact:         str(body.sender_contact, 120),
    sender_phone:           str(body.sender_phone, 40),
    description:            str(body.description, 1000),
    instructions:           str(body.instructions, 1000),
    vehicle_type:           str(body.vehicle_type, 30),
    payment_method:         str(body.payment_method, 30) || 'efectivo',
    suggested_price:        num(body.suggested_price),
    offer:                  str(body.offer, 30),
    date_scheduled:         str(body.date_scheduled, 40),
    promo_code:             str(body.promo_code, 50),
    promo_discount:         num(body.promo_discount) ?? 0,
    shopping_list:          shopping_list || null,
    max_budget:             max_budget || null,
    is_multi_stop:          isMultiStop,
    stop_count:             isMultiStop ? stops!.length : 1,
  };

  const { data: order, error } = await db
    .from('orders')
    .insert([safeBody])
    .select()
    .single();
  if (error) {
    console.error('[orders POST]', error.message, '— if column missing, run migration 025_mandaditos.sql');
    return serverError(error);
  }

  // Insert stops for multi-stop orders
  if (isMultiStop && stops && order) {
    const stopRows = stops.map((s, i) => ({
      order_id: order.id,
      sequence: i + 1,
      address: s.address,
      lat: s.lat ? Number(s.lat) : null,
      lng: s.lng ? Number(s.lng) : null,
      receiver_contact: s.receiver_contact || null,
      receiver_phone: s.receiver_phone || null,
      description: s.description || null,
      status: 'pending',
    }));
    const { error: stopsErr } = await db.from('order_stops').insert(stopRows);
    if (stopsErr) {
      // Roll back the order if stops failed (best effort)
      await db.from('orders').delete().eq('id', order.id);
      return serverError(stopsErr);
    }
  }

  // Note: anti-fraud PINs (pickup_code / delivery_pin) are generated when the
  // client accepts a driver offer — see /api/orders/offers PATCH action='accept'.

  // Aviso a los conductores emparejados. El push nativo (FCM) llega aunque la
  // app esté en segundo plano; la notificación in-app aparece en la campana.
  // Los pedidos programados no se avisan hasta que falten 30 minutos.
  if (order?.id && !safeBody.date_scheduled) {
    after(async () => {
      try {
        const { data: matched, error: matchError } = await db
          .from('driver_feed')
          .select('driver_email')
          .eq('order_id', order.id)
          .order('distance_km', { ascending: true })
          .limit(60);
        if (matchError || !matched?.length) return;

        const price = Number(order.offer ?? order.suggested_price ?? 0);
        const pickup = order.pickup_address || 'Origen';
        const delivery = order.delivery_address || 'Destino';
        const body = `${pickup} → ${delivery}${price > 0 ? ` · ${price.toLocaleString('es-PY')} Gs.` : ''}`;
        const title = order.order_type === 'viaje'
          ? 'Nuevo viaje solicitado'
          : order.order_type === 'flete'
            ? 'Nuevo flete solicitado'
            : 'Nuevo envío solicitado';

        await emitNotificationBulk(
          (matched as Array<{ driver_email: string }>).map((row) => ({
            userEmail: row.driver_email,
            type: 'new_order' as const,
            title,
            body,
            data: {
              order_id: order.id,
              vehicle_type: order.vehicle_type,
              order_type: order.order_type,
            },
            opts: { groupKey: `order:${order.id}:new` },
          })),
        );
      } catch (error) {
        console.error('[orders POST] No se pudieron avisar las solicitudes:', error);
      }
    });
  }

  return NextResponse.json(order, { status: 201 });
}

// PATCH: Transición de estado — requiere auth; ownership verificado via token
export async function PATCH(req: Request) {
  const user = await getAuthUser(req);
  if (!user) return unauthorized();
  const body = await req.json();
  const {
    order_id, status, fail_reason, return_reason, return_rejected_reason, cancel_reason,
    stop_id, stop_status, reorder_stops,
    pickup_code: submittedPickupCode,
    delivery_pin: submittedDeliveryPin,
    pin_override,
  } = body;

  // ── Reorder stops (nearest-neighbor optimization) ─────────────────────────
  if (Array.isArray(reorder_stops) && reorder_stops.length > 0) {
    if (!order_id) return NextResponse.json({ error: 'order_id required' }, { status: 400 });
    const db = sbAdmin();
    const { data: orderCheck } = await db
      .from('orders')
      .select('accepted_by, is_multi_stop')
      .eq('id', order_id)
      .single();
    if (!orderCheck) return NextResponse.json({ error: 'Order not found' }, { status: 404 });
    if (orderCheck.accepted_by?.toLowerCase() !== user.email) return forbidden('Not your order');

    // Validate payload: max 20 items, each must have stop_id (UUID) + sequence (int)
    if (reorder_stops.length > 20) return NextResponse.json({ error: 'Too many stops' }, { status: 400 });
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    for (const item of reorder_stops) {
      if (typeof item.stop_id !== 'string' || !UUID_RE.test(item.stop_id)) {
        return NextResponse.json({ error: 'Invalid stop_id' }, { status: 400 });
      }
      if (!Number.isInteger(item.sequence) || item.sequence < 1 || item.sequence > 100) {
        return NextResponse.json({ error: 'Invalid sequence' }, { status: 400 });
      }
    }

    // Update each pending stop's sequence atomically (only pending stops can be reordered)
    const updateErrors: string[] = [];
    for (const item of reorder_stops) {
      const { error } = await db
        .from('order_stops')
        .update({ sequence: item.sequence })
        .eq('id', item.stop_id)
        .eq('order_id', order_id)
        .eq('status', 'pending'); // only reorder pending stops
      if (error) updateErrors.push(item.stop_id);
    }
    if (updateErrors.length > 0) {
      console.error('[reorder_stops] partial failure', updateErrors);
      return NextResponse.json({ error: 'Partial update failure' }, { status: 500 });
    }
    return NextResponse.json({ success: true, reordered: reorder_stops.length });
  }

  // ── Stop-level update (multi-stop orders) ──────────────────────────────────
  if (stop_id && stop_status) {
    if (!order_id) return NextResponse.json({ error: 'order_id required' }, { status: 400 });
    const db = sbAdmin();
    // Verify driver owns this order
    const { data: orderCheck } = await db
      .from('orders')
      .select('accepted_by, is_multi_stop, status, order_type')
      .eq('id', order_id)
      .single();
    if (!orderCheck) return NextResponse.json({ error: 'Order not found' }, { status: 404 });
    if (orderCheck.accepted_by?.toLowerCase() !== user.email) return forbidden('Not your order');
    if (!['in_transit', 'picking_up'].includes(orderCheck.status)) {
      return NextResponse.json({ error: 'Order must be in_transit to update stops' }, { status: 409 });
    }

    const stopUpdate: Record<string, unknown> = { status: stop_status };
    if (stop_status === 'delivered') stopUpdate.delivered_at = new Date().toISOString();
    if (stop_status === 'failed' && fail_reason) stopUpdate.fail_reason = fail_reason;

    // ── Anti-fraud: validate delivery PIN for envio multi-stop stops ──────
    if (stop_status === 'delivered' && orderCheck?.order_type === 'envio') {
      if (!pin_override) {
        const { data: stopData } = await db
          .from('order_stops')
          .select('delivery_pin')
          .eq('id', stop_id)
          .single();
        // Only validate if the stop actually has a PIN set (migration may not have run yet)
        if (stopData?.delivery_pin && submittedDeliveryPin !== stopData.delivery_pin) {
          return NextResponse.json({ error: 'pin_invalid', field: 'stop_delivery' }, { status: 422 });
        }
      } else {
        // Override after max attempts — flag order for admin review
        await db.from('orders').update({ delivery_flagged: true }).eq('id', order_id);
      }
    }

    const { error: stopErr } = await db
      .from('order_stops')
      .update(stopUpdate)
      .eq('id', stop_id)
      .eq('order_id', order_id); // extra safety check
    if (stopErr) return serverError(stopErr);

    // Check if all stops are done (delivered or failed) → auto-transition order to 'delivered'
    const { data: remaining } = await db
      .from('order_stops')
      .select('id')
      .eq('order_id', order_id)
      .eq('status', 'pending');

    if (!remaining || remaining.length === 0) {
      // Count delivered vs failed outcomes for accurate status + notification
      const { data: allStops } = await db
        .from('order_stops')
        .select('status')
        .eq('order_id', order_id);
      const deliveredCount = (allStops || []).filter((s: { status: string }) => s.status === 'delivered').length;
      const failedCount    = (allStops || []).filter((s: { status: string }) => s.status === 'failed').length;
      const totalCount     = (allStops || []).length;
      // 'failed' only when ALL stops failed; otherwise 'delivered' (partial deliveries accepted)
      const finalStatus = deliveredCount === 0 && failedCount > 0 ? 'failed' : 'delivered';

      await db.from('orders').update({ status: 'in_transit' }).eq('id', order_id); // ensure correct base
      const { error: doneErr } = await db.from('orders').update({
        status: finalStatus,
        completed_at: new Date().toISOString(),
      }).eq('id', order_id);
      if (!doneErr) {
        // Charge commission only when at least one stop was delivered
        if (deliveredCount > 0) {
          let commErr = null;
          for (let attempt = 0; attempt < 3; attempt++) {
            if (attempt > 0) await new Promise(r => setTimeout(r, 500 * Math.pow(2, attempt - 1)));
            const { error } = await db.rpc('deduct_commission', { p_order_id: order_id });
            if (!error) { commErr = null; break; }
            commErr = error;
          }
          if (commErr) {
            console.error('[multi-stop] deduct_commission failed after 3 attempts:', commErr.message, '— order_id:', order_id, '— reverting');
            await db.from('orders').update({ status: 'in_transit', completed_at: null }).eq('id', order_id);
            return NextResponse.json({ error: 'Delivery confirmation failed, please try again.' }, { status: 503 });
          }
        }
        // Notify client with accurate counts
        const { data: ord } = await db.from('orders').select('client_email').eq('id', order_id).single();
        if (ord?.client_email) {
          const title = failedCount === 0
            ? 'Todos los envíos entregados'
            : failedCount === totalCount
              ? 'No se pudo entregar'
              : `${deliveredCount} de ${totalCount} paradas entregadas`;
          const body = failedCount === 0
            ? '¡Todos tus paquetes fueron entregados!'
            : failedCount === totalCount
              ? 'No se pudo completar ninguna entrega.'
              : `✅ ${deliveredCount} entregadas · ❌ ${failedCount} fallidas`;
          emitNotification(ord.client_email, 'status_change', title, body, { order_id, status: finalStatus }, { priority: 'urgent', groupKey: `order:${order_id}:done` });
        }
      }
      return NextResponse.json({ success: true, order_status: finalStatus, all_stops_done: true, delivered_count: deliveredCount, failed_count: failedCount });
    }

    return NextResponse.json({ success: true, stop_status, pending_stops: remaining.length });
  }

  if (!order_id || !status) {
    return NextResponse.json({ error: 'order_id and status required' }, { status: 400 });
  }

  // Driver-initiated transitions
  const driverAllowed: Record<string, string[]> = {
    // Mandadito payment flow (only valid for mandadito order_type)
    awaiting_payment:  ['accepted'],
    payment_confirmed: ['awaiting_payment'],
    // Driver can cancel a payment request → back to accepted (10-min rule enforced on client)
    accepted: ['awaiting_payment'],
    picking_up: ['accepted', 'payment_confirmed', 'awaiting_payment'],
    at_pickup:  ['picking_up'],
    in_transit: ['at_pickup', 'picking_up', 'failed', 'return_rejected'], // retry delivery
    delivered: ['in_transit'],
    failed: ['in_transit'],
    returning: ['failed', 'return_rejected'],
    return_delivered: ['driver_returning'],
    incident_closed: ['return_rejected'],
    driver_cancelled: ['picking_up', 'at_pickup'], // driver cancels en camino or at pickup
  };

  // Client-initiated transitions
  const clientAllowed: Record<string, string[]> = {
    driver_returning: ['returning'],
    returned: ['return_delivered'],
    return_rejected: ['return_delivered', 'returning'],
    cancelled: ['pending', 'negotiating', 'accepted', 'picking_up', 'at_pickup'],
    // client_confirmed = comprobante/recibo para cliente y admin
    // la comisión ya fue descontada automáticamente al marcar 'delivered'
    client_confirmed: ['delivered', 'commission_charged'],
  };

  const isDriverStatus = status in driverAllowed;
  const isClientStatus = status in clientAllowed;

  if (!isDriverStatus && !isClientStatus) {
    return NextResponse.json({ error: 'Invalid status transition' }, { status: 400 });
  }

  const db = sbAdmin();
  const { data: order } = await db
    .from('orders')
    .select('*')
    .eq('id', order_id)
    .single();

  if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 });

  if (isDriverStatus && order.accepted_by?.toLowerCase() !== user.email) {
    return forbidden('Not your order');
  }
  if (isClientStatus && order.client_email?.toLowerCase() !== user.email) {
    return forbidden('Not your order');
  }

  const allowedPrev = isClientStatus ? clientAllowed[status] : driverAllowed[status];
  if (!allowedPrev.includes(order.status)) {
    return NextResponse.json({ error: `Cannot transition from ${order.status} to ${status}` }, { status: 409 });
  }

  // ── Mandadito-only status guard ─────────────────────────────────────────
  if (['awaiting_payment', 'payment_confirmed'].includes(status) && order.order_type !== 'mandadito') {
    return NextResponse.json({ error: 'Status only valid for mandadito orders' }, { status: 409 });
  }

  // ── Anti-fraud PIN validation for envio orders ────────────────────────────
  // Only applies when the columns exist (graceful if migration hasn't run)
  if (order.order_type === 'envio') {
    // Pickup code: validated when driver starts delivery (at_pickup → in_transit)
    if (status === 'in_transit' && !pin_override) {
      if (order.pickup_code && submittedPickupCode !== order.pickup_code) {
        return NextResponse.json({ error: 'pin_invalid', field: 'pickup' }, { status: 422 });
      }
    }
    // Delivery PIN: validated when driver marks single-stop order as delivered
    if (status === 'delivered' && !order.is_multi_stop && !pin_override) {
      if (order.delivery_pin && submittedDeliveryPin !== order.delivery_pin) {
        return NextResponse.json({ error: 'pin_invalid', field: 'delivery' }, { status: 422 });
      }
    }
    // Pin override (after 5 failed attempts client-side) — flag for admin review
    if (pin_override && (status === 'in_transit' || status === 'delivered')) {
      await db.from('orders').update({ delivery_flagged: true }).eq('id', order_id);
    }
  }

  // ── Remis: no se finaliza lejos del destino sin confirmación del cliente ──
  // Solo aplica si la migración 120 está corrida y hay GPS reciente del driver; si no, se mantiene el comportamiento anterior.
  let flagFarFinish = false;
  if (status === 'delivered' && order.order_type === 'viaje' && 'finish_request_status' in order
      && order.finish_request_status !== 'accepted'
      && order.delivery_lat != null && order.delivery_lng != null) {
    const { data: loc } = await db.from('driver_locations').select('lat, lng, updated_at').eq('driver_email', user.email).maybeSingle();
    const fresh = loc?.updated_at && Date.now() - new Date(loc.updated_at).getTime() < 5 * 60_000;
    if (loc && fresh) {
      const distM = Math.round((await roadKm(loc.lat, loc.lng, order.delivery_lat, order.delivery_lng)) * 1000);
      if (distM > FINISH_TOLERANCE_M) {
        const askedAt = order.finish_request_at ? new Date(order.finish_request_at).getTime() : 0;
        const timedOut = order.finish_request_status === 'requested' && Date.now() - askedAt > FINISH_REQUEST_TIMEOUT_MS;
        if (!timedOut) {
          return NextResponse.json({ error: 'far_from_destination', distance_m: distM }, { status: 409 });
        }
        // El cliente no respondió: se permite cerrar con el monto original y se marca para revisión del admin
        flagFarFinish = true;
      }
    }
  }

  const { error } = await db.from('orders').update({ status }).eq('id', order_id);
  if (error) return serverError(error);
  if (flagFarFinish) await db.from('orders').update({ delivery_flagged: true }).eq('id', order_id);

  // Invalidate available-orders cache when an order leaves the public feed
  if (['accepted', 'cancelled', 'delivered', 'failed'].includes(status)) {
    await cacheDel('orders:v2:available');
  }

  // Columnas opcionales — fallan silenciosamente si la columna no existe en producción
  const extraUpdates: Record<string, unknown> = {};
  if (status === 'delivered') extraUpdates.completed_at = new Date().toISOString();
  if (status === 'failed') extraUpdates.completed_at = new Date().toISOString();
  if (status === 'client_confirmed') extraUpdates.confirmed_at = new Date().toISOString();
  if (status === 'failed' && fail_reason) extraUpdates.fail_reason = fail_reason;
  if (status === 'returning' && return_reason) extraUpdates.return_reason = return_reason;
  if (status === 'returning') extraUpdates.returning_at = new Date().toISOString();
  if (status === 'returning') extraUpdates.return_attempts = (Number(order.return_attempts) || 0) + 1;
  if (status === 'incident_closed') extraUpdates.incident_closed_at = new Date().toISOString();
  if (status === 'returned') extraUpdates.returned_at = new Date().toISOString();
  if (status === 'driver_cancelled') extraUpdates.cancel_reason = cancel_reason ?? null;
  if (status === 'driver_cancelled') extraUpdates.cancelled_at = new Date().toISOString();
  if (status === 'cancelled') {
    extraUpdates.cancelled_at = new Date().toISOString();
    if (typeof cancel_reason === 'string' && cancel_reason.trim()) extraUpdates.cancel_reason = cancel_reason.trim().slice(0, 300);
  }
  if (status === 'return_rejected' && return_rejected_reason) extraUpdates.return_rejected_reason = return_rejected_reason;
  if (Object.keys(extraUpdates).length > 0) {
    await db.from('orders').update(extraUpdates).eq('id', order_id);
  }

  // ── Registro de cancelaciones + reasignación automática ──────────────────
  // Si el driver cancela antes de recoger un pedido inmediato, el pedido vuelve a buscar conductor.
  let reassigned = false;
  if (status === 'driver_cancelled' || (status === 'cancelled' && order.accepted_by)) {
    reassigned = status === 'driver_cancelled' && !order.date_scheduled && order.order_type !== 'mandadito';
    try {
      await db.from('order_cancellations').insert({
        order_id,
        cancelled_by: status === 'driver_cancelled' ? 'driver' : 'cliente',
        user_email: user.email,
        reason: typeof cancel_reason === 'string' ? cancel_reason.trim().slice(0, 300) || null : null,
        reassigned,
      });
    } catch { /* migración 119 pendiente: no bloquea la cancelación */ }
    if (reassigned) {
      const reopen: Record<string, unknown> = {
        status: 'pending', accepted_by: null, accepted_at: null, pickup_code: null, delivery_pin: null,
      };
      if (order.suggested_price != null) reopen.offer = order.suggested_price;
      const { error: reopenErr } = await db.from('orders').update(reopen).eq('id', order_id);
      if (reopenErr) {
        console.error('[orders PATCH] reassign failed:', reopenErr.message);
        reassigned = false;
      } else {
        await db.from('driver_offers').update({ status: 'rejected', updated_at: new Date().toISOString() })
          .eq('order_id', order_id).in('status', ['pending', 'accepted']);
        await cacheDel('orders:v2:available');
      }
    }
  }

  // ── Descontar comisión automáticamente cuando el driver confirma entrega ──
  // El RPC deduct_commission también actualiza el status a 'commission_charged'
  if (status === 'delivered') {
    // Retry up to 3 times with exponential backoff (500ms, 1000ms, 2000ms)
    let rpcErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await new Promise(r => setTimeout(r, 500 * Math.pow(2, attempt - 1)));
      const result = await db.rpc('deduct_commission', { p_order_id: order_id });
      if (!result.error) { rpcErr = null; break; }
      rpcErr = result.error;
    }
    if (rpcErr) {
      // All retries failed — revert status so the driver can retry delivery confirmation
      console.error('[orders PATCH] deduct_commission failed after 3 attempts:', rpcErr.message, '— order_id:', order_id, '— reverting to in_transit');
      await db.from('orders').update({ status: 'in_transit', completed_at: null }).eq('id', order_id);
      return NextResponse.json({ error: 'Delivery confirmation failed, please try again.' }, { status: 503 });
    }
  }

  // ── Notify the other party about the status change ──
  const statusLabels: Record<string, string> = {
    awaiting_payment: '💳 Tu conductor solicita el pago — transferí y sube tu comprobante',
    payment_confirmed: '✅ Pago confirmado — tu conductor va a buscar tus productos',
    picking_up: '🚗 El conductor va en camino a recoger tu paquete',
    at_pickup:  '📍 El conductor llegó al punto de retiro',
    in_transit: '🚚 Tu paquete está en tránsito',
    delivered: '✅ ¡Tu paquete fue entregado!',
    failed: '⚠️ Hubo un problema con la entrega',
    returning: '⚠️ El conductor solicita devolver tu paquete — acción requerida',
    returned: 'Tu paquete fue devuelto',
    cancelled: 'El pedido fue cancelado',
    driver_cancelled: '⚠️ El conductor canceló el envío',
    client_confirmed: 'El cliente confirmó la recepción',
  };
  // Urgent statuses deserve popup + sound
  const urgentStatuses = ['awaiting_payment', 'payment_confirmed', 'picking_up', 'at_pickup', 'delivered', 'failed', 'returned', 'returning'];
  let label = statusLabels[status];
  if (status === 'driver_cancelled' && reassigned) label = '⚠️ Tu conductor canceló. Estamos buscando otro conductor para vos';
  if (status === 'cancelled' && typeof cancel_reason === 'string' && cancel_reason.trim()) label = `El cliente canceló el pedido: ${cancel_reason.trim().slice(0, 120)}`;
  // Override for mandadito: driver confirms payment → goes to pick up in one step
  if (status === 'picking_up' && order.order_type === 'mandadito' && order.status === 'awaiting_payment') {
    label = '✅ Tu conductor confirmó el pago y va al local a buscar tus productos';
  }
  if (label) {
    const targetEmail = isDriverStatus ? order.client_email : order.accepted_by;
    if (targetEmail) {
      emitNotification(
        targetEmail,
        'status_change',
        'Actualización de envío',
        label,
        { order_id, status },
        { priority: urgentStatuses.includes(status) ? 'urgent' : 'high', groupKey: `order:${order_id}:${status}` },
      );
    }
  }

  return NextResponse.json({ success: true, status });
}
