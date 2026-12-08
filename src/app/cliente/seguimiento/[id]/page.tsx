'use client';

export const dynamic = 'force-dynamic';

import { useEffect, useRef, useState, useCallback } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import Image from 'next/image';
import { supabase } from '@/lib/supabaseClient';
import { authFetch } from '@/lib/authFetch';
import { haversineKm } from '@/lib/geo';
import { Icon, type IconName } from '@/components/Icon';
import { getStatusTone } from '@/lib/statusPalette';
import ChatModal from '@/components/ChatModal';
import { playArrivingAlert } from '@/lib/audio';
import { conservativeArrivalDistance, nextArrivalAlert } from '@/lib/arrivalAlert';
import RatingModal from '@/components/RatingModal';
import SearchingDriver from '../../components/SearchingDriver';
import { playMessageAlert } from '@/lib/audio';
import { routePinHtml, PIN_A_COLOR, PIN_B_COLOR, PIN_W, PIN_H } from '@/lib/mapPins';
import { themeTile, createVehicleMarker, vehicleKindFrom } from '@/lib/mapVehicle';
import { canAlertArrival, isFreshLocation, isNewerLocation, normalizeLiveLocation, shouldUseStoredLocation, trackingLocationQuality, type LiveLocation } from '@/lib/liveLocation';

// ─── Types ────────────────────────────────────────────────────────────────────

interface VehicleInfo {
  label: string | null;    // e.g. 'Moto'
  brand: string | null;    // e.g. 'Taiga 150'
  plate: string | null;    // e.g. 'ACF 5432'
  photo: string | null;    // profile photo URL
  phone: string | null;    // Tigo Money / contact number
  tigoMoneyAlias: string | null; // dedicated payment alias
}

const VEHICLE_LABELS: Record<string, string> = {
  moto: 'Moto', auto: 'Auto', moto_carro: 'Moto Carro', camion: 'Camion',
};

interface OrderDetail {
  id: string;
  status: string;
  pickup_address: string | null;
  delivery_address: string | null;
  pickup_lat: number | null;
  pickup_lng: number | null;
  delivery_lat: number | null;
  delivery_lng: number | null;
  accepted_by: string | null;   // driver email
  driver_name: string | null;
  driver_photo: string | null;
  driver_avg_rating: number | null;
  driver_rating?: number | null;
  offer: number | null;
  created_at: string;
  type: 'delivery' | 'service';
  // for tecnico jobs
  client_address?: string | null;
  client_lat?: number | null;
  client_lng?: number | null;
  tecnico_email?: string | null;
  tecnico_name?: string | null;
  tecnico_photo?: string | null;
  tecnico_rating?: number | null;
  agreed_price?: number | null;
  service_type?: string | null;
  extra_charge?: number | null;
  extra_reason?: string | null;
  // multi-stop
  order_stops?: Array<{ sequence: number; address: string; lat?: number | null; lng?: number | null; status?: string; delivery_pin?: string | null }> | null;
  // anti-fraud PINs (envio orders only)
  order_type?: string | null;
  pickup_code?: string | null;
  delivery_pin?: string | null;
  client_email?: string | null;
  is_multi_stop?: boolean | null;
  // mandadito fields
  shopping_list?: string | null;
  max_budget?: number | null;
  payment_proof_url?: string | null;
  actual_amount?: number | null;
  // remis: solicitud de finalizar lejos del destino
  finish_request_status?: string | null;
  finish_request_kind?: string | null;
  finish_request_amount?: number | null;
  finish_request_dist_m?: number | null;
  original_offer?: number | null;
}

interface DriverLoc {
  lat: number;
  lng: number;
  updated_at: string;
  capturedAt?: number | null;
  heading?: number;
  speed?: number;
  accuracy?: number;
}

const STATUS_ACTIVE = new Set([
  'accepted', 'assigned', 'picking_up', 'at_pickup', 'in_transit', 'in_progress',
  'returning', 'driver_returning',
  'en_route', 'arrived', 'completion_pending',
  'awaiting_payment', 'payment_confirmed',
]);

const POLL_INTERVAL = 5_000; // 5s: respaldo si el broadcast en tiempo real falla

function fmtGs(n: number | null) {
  return n != null ? `${Number(n).toLocaleString('es-PY')} Gs` : '—';
}

function statusLabel(status: string) {
  const map: Record<string, { text: string; icon: IconName }> = {
    awaiting_payment: { text: 'Transferí al driver', icon: 'clock' },
    payment_confirmed: { text: 'Pago confirmado', icon: 'check' },
    accepted: { text: 'Conductor asignado', icon: 'check' },
    picking_up: { text: 'Conductor en camino', icon: 'truck' },
    at_pickup: { text: 'Conductor en recogida', icon: 'map-pin' },
    in_transit: { text: 'En transito', icon: 'truck' },
    in_progress: { text: 'En curso', icon: 'tool' },
    returning: { text: 'Devolviendo paquete', icon: 'refresh' },
    driver_returning: { text: 'Conductor regresando', icon: 'refresh' },
    en_route: { text: 'Tecnico en camino', icon: 'tool' },
    arrived: { text: 'Tecnico llego', icon: 'map-pin' },
    completion_pending: { text: 'Completando servicio', icon: 'clock' },
    delivered: { text: 'Entregado', icon: 'package' },
    completado: { text: 'Servicio completado', icon: 'check' },
    commission_charged: { text: 'Completado', icon: 'check' },
    cancelled: { text: 'Cancelado', icon: 'x' },
  };
  const tone = getStatusTone(status);
  const entry = map[status] ?? { text: status, icon: 'exclamation' };
  return { ...entry, color: tone.color };
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function SeguimientoPage() {
  const params = useParams();
  const router = useRouter();
  const id = typeof params?.id === 'string' ? params.id : Array.isArray(params?.id) ? params.id[0] : '';

  // Detect type from URL query ?type=service or default delivery
  const [type, setType] = useState<'delivery' | 'service'>('delivery');

  const mapRef   = useRef<HTMLDivElement>(null);
  const mapInst  = useRef<any>(null);
  const leafletRef = useRef<any>(null);
  const initRef  = useRef(false);
  const tileRef  = useRef<any>(null);
  const driverMarkerRef = useRef<any>(null);
  const fitKeyRef = useRef('');
  const glideRef = useRef<number>(0);
  const destMarkerRef   = useRef<any>(null);
  const pickupMarkerRef = useRef<any>(null);
  const routeLineRef    = useRef<any>(null);
  const stopMarkersRef  = useRef<any[]>([]);
  const intervalRef     = useRef<ReturnType<typeof setInterval> | null>(null);
  const broadcastChRef  = useRef<ReturnType<typeof supabase.channel> | null>(null);
  const subscribedDriverRef = useRef<string>('');
  const lastLiveLocationRef = useRef<LiveLocation | null>(null);
  const lastLiveReceivedRef = useRef(0);
  const lastStoredAtRef = useRef(0);
  const lastStoredUpdateRef = useRef(0);
  const trackedDriverRef = useRef('');
  const followDriverRef = useRef(true);
  const lastRouteKey      = useRef<string>('');
  const routeRequestRef   = useRef(0);
  const etaFromApiRef     = useRef<boolean>(false);
  const vehicleFetchedRef = useRef<string | null>(null);
  const fetchVehicleRef   = useRef<((email: string) => void) | null>(null);
  const vehicleRef        = useRef<VehicleInfo | null>(null);

  const [order,    setOrder]    = useState<OrderDetail | null>(null);
  const [stopsOpen, setStopsOpen] = useState(false);
  const [vehicle,  setVehicle]  = useState<VehicleInfo | null>(null);
  const [driverLoc, setDriverLoc] = useState<DriverLoc | null>(null);
  const [followingDriver, setFollowingDriver] = useState(true);
  const [locationClock, setLocationClock] = useState(() => Date.now());
  useEffect(() => () => { routeRequestRef.current += 1; }, []);
  useEffect(() => {
    const timer = setInterval(() => setLocationClock(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, []);
  const [mapReady, setMapReady] = useState(false);
  const [mapFull, setMapFull] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => mapInst.current?.invalidateSize(), 80);
    return () => clearTimeout(t);
  }, [mapFull]);
  const [themeVersion, setThemeVersion] = useState(0);
  const [loading,  setLoading]  = useState(true);
  const [eta,      setEta]      = useState<{ distKm: number; etaMin: number | null; fromApi: boolean } | null>(null);
  const [routeTotals, setRouteTotals] = useState<{ distKm: number; etaMin: number; stops: number } | null>(null);
  const [error,    setError]    = useState('');
  const [chatOpen, setChatOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [finishBusy, setFinishBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [myEmail,  setMyEmail]  = useState('');
  const [pinsOpen, setPinsOpen] = useState(false);
  const [myName,   setMyName]   = useState<string | null>(null);
  const [chatToast, setChatToast] = useState<{ text: string; from: string | null } | null>(null);
  const [chatUnread, setChatUnread] = useState(0);
  const [ratingDone, setRatingDone] = useState(false);
  const chatToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Mandadito: payment proof upload state
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [proofPreview, setProofPreview] = useState<string | null>(null);
  const [uploadingProof, setUploadingProof] = useState(false);
  const [proofUploaded, setProofUploaded] = useState(false);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const proofInputRef = useRef<HTMLInputElement | null>(null);

  // ── Read type + chat from query param, get session ────────────────────────
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const q = new URLSearchParams(window.location.search);
      if (q.get('type') === 'service') setType('service');
      if (q.get('chat') === '1') setChatOpen(true);
    }
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session?.user) {
        setMyEmail(session.user.email ?? '');
        setMyName(session.user.user_metadata?.full_name ?? session.user.user_metadata?.name ?? null);
      }
    });
  }, []);

  // ── Auth token ────────────────────────────────────────────────────────────
  const getToken = useCallback(async () => {
    const { data: { session } } = await supabase.auth.getSession();
    return session?.access_token ?? '';
  }, []);

  // ── Fetch driver/tecnico vehicle info + photo (called once) ────────────────
  const fetchVehicle = useCallback(async (driverEmail: string) => {
    try {
      const token = await getToken();
      const res = await fetch(`/api/driver-profile?email=${encodeURIComponent(driverEmail)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const p = json?.profile;
      if (vehicleFetchedRef.current !== driverEmail) return;
      if (!p) throw new Error('Perfil no disponible');
      const vmode = p.transport_mode || '';
      let brand = '';
      try { const vd = JSON.parse(p.vehicle_type || '{}'); brand = vd[vmode]?.marca || ''; } catch { brand = p.vehicle_type || ''; }
      setVehicle({
        label: VEHICLE_LABELS[vmode] || vmode || null,
        brand: brand || null,
        plate: p.license_plate || null,
        photo: p.profile_photo || null,
        phone: p.phone || null,
        tigoMoneyAlias: p.tigo_money_alias || null,
      });
      vehicleRef.current = {
        label: VEHICLE_LABELS[vmode] || vmode || null,
        brand: brand || null,
        plate: p.license_plate || null,
        photo: p.profile_photo || null,
        phone: p.phone || null,
        tigoMoneyAlias: p.tigo_money_alias || null,
      };
    } catch (error) {
      console.warn('[Seguimiento] No se pudo cargar el perfil del conductor:', error);
      if (vehicleFetchedRef.current === driverEmail) vehicleFetchedRef.current = null;
    }
  }, [getToken]);

  // keep ref in sync so fetchOrder can call it without being a dep
  useEffect(() => { fetchVehicleRef.current = fetchVehicle; }, [fetchVehicle]);

  // ── Fetch order details ───────────────────────────────────────────────────
  const fetchOrder = useCallback(async () => {
    try {
      const token = await getToken();
      if (type === 'service') {
        const res = await fetch(`/api/tecnico/jobs?job_id=${id}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        const job = json.data?.[0] ?? json;
        if (!job?.id) { setError('Trabajo no encontrado'); return; }
        const mapped: OrderDetail = {
          id: job.id,
          status: job.status,
          pickup_address: null,
          delivery_address: null,
          pickup_lat: null,
          pickup_lng: null,
          delivery_lat: job.client_lat ?? null,
          delivery_lng: job.client_lng ?? null,
          accepted_by: job.tecnico_email ?? null,
          driver_name: job.tecnico_name ?? null,
          driver_photo: job.tecnico_photo ?? null,
          driver_avg_rating: job.tecnico_rating ?? null,
          offer: job.agreed_price ?? null,
          created_at: job.created_at,
          type: 'service',
          client_address: job.client_address,
          tecnico_email: job.tecnico_email,
          service_type: job.service_type,
          extra_charge: job.extra_charge ?? null,
          extra_reason: job.extra_reason ?? null,
        };
        setOrder(mapped);
        setError('');
        if (mapped.accepted_by && mapped.accepted_by !== vehicleFetchedRef.current) {
          vehicleFetchedRef.current = mapped.accepted_by;
          vehicleRef.current = null;
          setVehicle(null);
          fetchVehicleRef.current?.(mapped.accepted_by);
        }
      } else {
        const res = await fetch(`/api/orders?id=${id}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) {
          if (res.status === 404) { setError('Pedido no encontrado'); return; }
          throw new Error(`HTTP ${res.status}`);
        }
        const ord = await res.json();
        if (!ord?.id) { setError('Pedido no encontrado'); return; }
        const mapped: OrderDetail = { ...ord, type: 'delivery' };
        setOrder(mapped);
        setError('');
        if (mapped.accepted_by && mapped.accepted_by !== vehicleFetchedRef.current) {
          vehicleFetchedRef.current = mapped.accepted_by;
          vehicleRef.current = null;
          setVehicle(null);
          fetchVehicleRef.current?.(mapped.accepted_by);
        }
      }
    } catch (error) {
      console.warn('[Seguimiento] No se pudo actualizar el pedido:', error);
      setError('No se pudo actualizar el pedido. Revisá tu conexión.');
    } finally {
      setLoading(false);
    }
  }, [id, type, getToken]);

  // ── Fetch driver location ─────────────────────────────────────────────────
  const fetchDriverLoc = useCallback(async () => {
    try {
      const token = await getToken();
      const query = type === 'service' ? `job_id=${id}` : `order_id=${id}`;
      const res = await fetch(`/api/driver-location?${query}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return;
      const loc = await res.json();
      if (loc?.lat != null) {
        if (type === 'service') { setDriverLoc(loc); return loc; }
        const storedAt = Date.parse(loc.updated_at);
        const capturedAt = loc.captured_at ? Date.parse(loc.captured_at) : null;
        const location = normalizeLiveLocation({ lat: loc.lat, lng: loc.lng, capturedAt: capturedAt ?? storedAt, accuracy: loc.accuracy_meters });
        const usable = capturedAt === null
          ? Date.now() - lastLiveReceivedRef.current > 20_000
          : location && shouldUseStoredLocation(location, lastStoredAtRef.current, lastLiveLocationRef.current, lastLiveReceivedRef.current);
        if (location && Number.isFinite(storedAt) && storedAt > lastStoredUpdateRef.current && usable) {
          lastStoredUpdateRef.current = storedAt;
          if (capturedAt !== null) lastStoredAtRef.current = location.capturedAt;
          setDriverLoc({ lat: location.lat, lng: location.lng, updated_at: loc.updated_at, capturedAt, accuracy: location.accuracy });
          return loc;
        }
      }
    } catch (error) { console.warn('[Seguimiento] No se pudo consultar la ubicación:', error); }
    return null;
  }, [id, type, getToken]);

  // ── Map init (Leaflet, no WebGL) ──────────────────────────────────────────
  useEffect(() => {
    if (!mapRef.current || initRef.current) return;
    initRef.current = true;
    let mounted = true;

    (async () => {
      if (!document.getElementById('leaflet-css')) {
        const link = document.createElement('link');
        link.id = 'leaflet-css';
        link.rel = 'stylesheet';
        link.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
        document.head.appendChild(link);
      }

      const L = (await import('leaflet')).default;
      leafletRef.current = L;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      delete (L.Icon.Default.prototype as any)._getIconUrl;
      L.Icon.Default.mergeOptions({
        iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
        iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
        shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
      });

      if (!mounted || !mapRef.current) return;

      const map = L.map(mapRef.current, {
        center: [-25.2637, -57.5759],
        zoom: 13,
        zoomControl: false,
        attributionControl: false,
      });
      L.control.attribution({ prefix: false, position: 'bottomleft' }).addTo(map);
      const zc = L.control.zoom({ position: 'topright' }).addTo(map);
      const zcEl = zc.getContainer();
      if (zcEl) zcEl.style.marginTop = 'calc(env(safe-area-inset-top, 0px) + 66px)';
      const base = themeTile();
      const tile = L.tileLayer(base.url, { attribution: base.attr, maxZoom: 19 });
      tile.addTo(map);
      tileRef.current = tile;
      mapInst.current = map;
      map.on('dragstart', () => { followDriverRef.current = false; setFollowingDriver(false); });

      const ro = new ResizeObserver(() => map.invalidateSize());
      ro.observe(mapRef.current!);

      if (mounted) setMapReady(true);
    })();

    return () => { mounted = false; };
  }, []);

  // ── Swap tile layer cuando cambia el tema (claro/oscuro) ──────────────────
  useEffect(() => {
    const obs = new MutationObserver(() => setThemeVersion(v => v + 1));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);
  useEffect(() => {
    const map = mapInst.current;
    const L = leafletRef.current;
    if (!map || !L) return;
    if (tileRef.current) map.removeLayer(tileRef.current);
    const base = themeTile();
    const tile = L.tileLayer(base.url, { attribution: base.attr, maxZoom: 19 });
    tile.addTo(map); tile.bringToBack(); tileRef.current = tile;
  }, [themeVersion]);

  // ── Vehículo del conductor: se desliza y rota con cada ubicación nueva ────
  useEffect(() => {
    const map = mapInst.current;
    const L = leafletRef.current;
    if (!mapReady || !map || !L || !driverLoc || type === 'service') return;
    const dLat = Number(driverLoc.lat);
    const dLng = Number(driverLoc.lng);
    if (!Number.isFinite(dLat) || !Number.isFinite(dLng)) return;
    const kind = vehicleKindFrom(vehicleRef.current?.label);
    if (!driverMarkerRef.current) {
      driverMarkerRef.current = createVehicleMarker(L, map, dLat, dLng, kind, driverLoc);
    } else {
      driverMarkerRef.current.setKind(kind);
      driverMarkerRef.current.move(dLat, dLng, driverLoc);
    }
    // Si el vehículo se acerca al borde de la pantalla, el mapa lo sigue
    if (followDriverRef.current && !map.getBounds().pad(-0.2).contains([dLat, dLng])) {
      map.panTo([dLat, dLng], { animate: true, duration: 1 });
    }
  }, [driverLoc, mapReady, type]);

  // ── Update map when order + location change ───────────────────────────────
  useEffect(() => {
    const map = mapInst.current;
    const L   = leafletRef.current;
    if (!map || !L || !order) return;

    try {

    const destLat = order.delivery_lat ?? order.client_lat ?? null;
    const destLng = order.delivery_lng ?? order.client_lng ?? null;

    // Antes de iniciar el viaje: solo se muestra A (el conductor va hacia el punto de recogida)
    const preTrip = type !== 'service'
      && ['accepted', 'assigned', 'picking_up', 'at_pickup'].includes(String(order.status))
      && order.pickup_lat != null && order.pickup_lng != null;

    // ── Destination marker (B) ──
    if (preTrip) {
      if (destMarkerRef.current) { map.removeLayer(destMarkerRef.current); destMarkerRef.current = null; }
    } else if (destLat != null && destLng != null) {
      const pinB = L.divIcon({
        className: '',
        html: routePinHtml('B', PIN_B_COLOR),
        iconSize: [PIN_W, PIN_H], iconAnchor: [PIN_W / 2, PIN_H],
      });
      if (destMarkerRef.current) { map.removeLayer(destMarkerRef.current); }
      destMarkerRef.current = L.marker([destLat, destLng], { icon: pinB }).addTo(map);
    }

    // ── Pickup marker (A) ──
    if (order.pickup_lat != null && order.pickup_lng != null) {
      const pinA = L.divIcon({
        className: '',
        html: routePinHtml('A', PIN_A_COLOR),
        iconSize: [PIN_W, PIN_H], iconAnchor: [PIN_W / 2, PIN_H],
      });
      if (pickupMarkerRef.current) { map.removeLayer(pickupMarkerRef.current); }
      pickupMarkerRef.current = L.marker([order.pickup_lat, order.pickup_lng], { icon: pinA }).addTo(map);
    }

    // ── Stop markers (P1, P2 ...) ──
    stopMarkersRef.current.forEach(m => { try { map.removeLayer(m); } catch { /* ignore */ } });
    stopMarkersRef.current = [];
    if (order.order_stops && order.order_stops.length > 0) {
      const colors = ['#f59e0b','#fb923c','#facc15','#a3e635','#34d399','#22d3ee','#818cf8','#e879f9'];
      const sorted = [...order.order_stops].sort((a, b) => a.sequence - b.sequence);
      sorted.forEach((s, i) => {
        if (s.lat != null && s.lng != null) {
          const isDone = s.status === 'delivered';
          const isFailed = s.status === 'failed';
          const bg = isDone ? '#22c55e' : isFailed ? '#ef4444' : (colors[i % colors.length]);
          const icon = isDone ? '✓' : isFailed ? '✗' : `${s.sequence}`;
          const pinP = L.divIcon({
            className: '',
            html: `<div style="background:${bg};color:#111;font-size:11px;font-weight:900;width:26px;height:26px;border-radius:50%;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 8px rgba(0,0,0,0.5);border:2px solid rgba(255,255,255,0.6);">${icon}</div>`,
            iconSize: [26, 26], iconAnchor: [13, 26],
          });
          const marker = L.marker([Number(s.lat), Number(s.lng)], { icon: pinP })
            .addTo(map)
            .bindPopup(`<b>Parada ${s.sequence}</b><br/>${s.address}`);
          stopMarkersRef.current.push(marker);
        }
      });
    }

    // ── Driver marker (moving) ──
    if (driverLoc) {
      const dLat = Number(driverLoc.lat);
      const dLng = Number(driverLoc.lng);
      const name = order.driver_name ?? (type === 'service' ? 'Técnico' : 'Conductor');
      const inits = name.split(' ').slice(0, 2).map((w: string) => w[0]?.toUpperCase() ?? '').join('');
      const color = type === 'service' ? '#8b5cf6' : '#22c55e';
      const photo = vehicleRef.current?.photo ?? order.driver_photo ?? null;

      const innerHtml = photo
        ? `<img src="${photo}" style="width:42px;height:42px;border-radius:50%;object-fit:cover;" />`
        : `<div style="width:42px;height:42px;border-radius:50%;background:${color};color:#fff;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:14px;">${inits || (type === 'service' ? 'T' : 'D')}</div>`;

      const driverIcon = L.divIcon({
        className: '',
        html: `<div style="position:relative;width:42px;">
          <div style="width:42px;height:42px;border-radius:50%;border:3px solid ${color};box-shadow:0 3px 14px rgba(0,0,0,0.4);overflow:hidden;">${innerHtml}</div>
          <div style="width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;
            border-top:9px solid ${color};margin-left:16px;"></div>
        </div>`,
        iconSize: [42, 54],
        iconAnchor: [21, 54],
      });

      if (type !== 'service') {
        // El vehículo del delivery se mueve en su propio efecto (no depende de la ruta)
      } else if (driverMarkerRef.current) {
        const marker = driverMarkerRef.current;
        const from = marker.getLatLng();
        const dist = Math.abs(from.lat - dLat) + Math.abs(from.lng - dLng);
        marker.setIcon(driverIcon);
        if (glideRef.current) cancelAnimationFrame(glideRef.current);
        // Saltos muy grandes (primer fix o GPS recuperado) no se animan
        if (dist < 0.0003 || dist > 0.05) {
          marker.setLatLng([dLat, dLng]);
        } else {
          const t0 = performance.now();
          const DURATION = 1200;
          const step = (now: number) => {
            const k = Math.min(1, (now - t0) / DURATION);
            const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
            marker.setLatLng([from.lat + (dLat - from.lat) * e, from.lng + (dLng - from.lng) * e]);
            if (k < 1) glideRef.current = requestAnimationFrame(step);
          };
          glideRef.current = requestAnimationFrame(step);
        }
      } else {
        driverMarkerRef.current = L.marker([dLat, dLng], { icon: driverIcon })
          .addTo(map)
          .bindPopup(`<b>${name}</b>`);
      }

      // ── Route: optimized multi-stop via /api/maps/directions segments ──
      if (destLat != null && destLng != null) {
        const nDestLat = Number(destLat);
        const nDestLng = Number(destLng);

        // Build ordered waypoints for route drawing:
        // Multi-stop: driver → pending stops only (skip delivered & failed — no dest duplication)
        // Single-stop (no order_stops): driver → delivery destination
        const pendingStops = order.order_stops
          ? [...order.order_stops]
              .filter(s => s.status === 'pending' && s.lat != null && s.lng != null)
              .sort((a, b) => a.sequence - b.sequence)
          : [];

        const hasOrderStops = (order.order_stops?.length ?? 0) > 0;
        const waypoints: Array<{ lat: number; lng: number }> = preTrip
          ? [{ lat: dLat, lng: dLng }, { lat: Number(order.pickup_lat), lng: Number(order.pickup_lng) }]
          : [
          { lat: dLat, lng: dLng },
          ...pendingStops.map(s => ({ lat: Number(s.lat), lng: Number(s.lng) })),
          // Single-stop legacy: append delivery dest (it is NOT already covered by order_stops)
          ...(hasOrderStops ? [] : [{ lat: nDestLat, lng: nDestLng }]),
        ];

        // Route key: driver position (low-res) + stop statuses + dest
        const routeKey = (preTrip ? 'A:' : 'B:') + waypoints.map(w => `${w.lat.toFixed(3)},${w.lng.toFixed(3)}`).join('|');
        if (routeKey !== lastRouteKey.current) {
          lastRouteKey.current = routeKey;
          const requestId = ++routeRequestRef.current;
          etaFromApiRef.current = false;
          setEta(null);
          setRouteTotals(null);

        getToken().then(async token => {
            // Fetch each segment in sequence, collect all coord arrays
            const segmentCoords: Array<[number, number]> = [];
            let totalDurationSec = 0;
            let totalDistanceM = 0;
            let firstSegDurationSec = 0;
            let firstSegDistanceM = 0;
            let apiSuccess = false;
            let allSegmentsComplete = true;

            for (let i = 0; i < waypoints.length - 1; i++) {
              try {
                const r = await fetch('/api/maps/directions', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                  body: JSON.stringify({ from: waypoints[i], to: waypoints[i + 1] }),
                });
                if (!r.ok) throw new Error('segment failed');
                const json = await r.json();
                if (json?.coords?.length > 1) {
                  // Avoid duplicating the junction point between segments
                  const pts: Array<[number, number]> = json.coords.map((c: { lat: number; lng: number }) => [Number(c.lat), Number(c.lng)] as [number, number]);
                  if (segmentCoords.length > 0) pts.shift(); // remove overlap
                  segmentCoords.push(...pts);
                  const segDur = Number(json.duration_seconds || 0);
                  const segDist = Number(json.distance_meters || 0);
                  if (!Number.isFinite(segDur) || segDur <= 0 || !Number.isFinite(segDist) || segDist <= 0) allSegmentsComplete = false;
                  if (Number.isFinite(segDur) && segDur > 0) totalDurationSec += segDur;
                  if (Number.isFinite(segDist) && segDist > 0) totalDistanceM += segDist;
                  if (i === 0) { firstSegDurationSec = segDur; firstSegDistanceM = segDist; }
                  apiSuccess = true;
                } else {
                  allSegmentsComplete = false;
                  // Straight line segment fallback
                  if (segmentCoords.length > 0) {
                    segmentCoords.push([waypoints[i + 1].lat, waypoints[i + 1].lng]);
                  } else {
                    segmentCoords.push([waypoints[i].lat, waypoints[i].lng]);
                    segmentCoords.push([waypoints[i + 1].lat, waypoints[i + 1].lng]);
                  }
                }
              } catch {
                allSegmentsComplete = false;
                // Straight line segment on error
                if (segmentCoords.length > 0) {
                  segmentCoords.push([waypoints[i + 1].lat, waypoints[i + 1].lng]);
                } else {
                  segmentCoords.push([waypoints[i].lat, waypoints[i].lng]);
                  segmentCoords.push([waypoints[i + 1].lat, waypoints[i + 1].lng]);
                }
              }
            }

            if (routeRequestRef.current !== requestId || mapInst.current !== map) return;
            // Draw combined polyline
            if (routeLineRef.current) { map.removeLayer(routeLineRef.current); routeLineRef.current = null; }
            if (segmentCoords.length > 1) {
              routeLineRef.current = L.layerGroup([
                L.polyline(segmentCoords, { color: '#fff', weight: apiSuccess ? 9 : 5, opacity: apiSuccess ? 0.95 : 0.6, lineJoin: 'round', lineCap: 'round' }),
                L.polyline(segmentCoords, {
                  color, weight: apiSuccess ? 5.5 : 2.5,
                  opacity: apiSuccess ? 1 : 0.8,
                  dashArray: allSegmentsComplete ? undefined : '8 5',
                  lineJoin: 'round', lineCap: 'round',
                }),
              ]).addTo(map);
            }

            // ETA = first segment only (driver → next pending stop / final dest)
            // This matches what the home card shows: "time until driver arrives at you"
            if (apiSuccess) {
              // Per-segment durations and distances tracked per-fetch — use segment 0 result
              // We re-fetch segment 0 result already resolved when i=0 above.
              // Best approach: track first-segment stats separately.
            }

            // Collect first-segment result and total separately
            // Re-fetch segment 0 for ETA, we already have totals.
            // Actually: segments were fetched in order; firstSegDuration set below.
            // NOTE: We set ETA from the first segment fetch result inline — see firstSegDuration tracking.

            // ETA badge = first segment (driver → next stop)
            if (firstSegDurationSec > 0) {
              const etaMin = Math.max(1, Math.round(firstSegDurationSec / 60));
              // waypoints[1] may not exist when all stops are resolved — fall back to dest coords
              const distKm = firstSegDistanceM > 0 ? firstSegDistanceM / 1000 : haversineKm(dLat, dLng, waypoints[1]?.lat ?? nDestLat, waypoints[1]?.lng ?? nDestLng);
              etaFromApiRef.current = true;
              setEta({ distKm, etaMin, fromApi: true });
            } else if (waypoints.length >= 2) {
              const distKm = haversineKm(dLat, dLng, waypoints[1].lat, waypoints[1].lng);
              etaFromApiRef.current = false;
              setEta({ distKm, etaMin: type === 'service' ? Math.max(1, Math.round(distKm * 2)) : null, fromApi: false });
            }

            // Total route stats (multi-stop summary)
            if (apiSuccess && allSegmentsComplete && totalDurationSec > 0 && waypoints.length > 2) {
              setRouteTotals({
                distKm: totalDistanceM > 0 ? totalDistanceM / 1000 : haversineKm(dLat, dLng, nDestLat, nDestLng),
                etaMin: Math.max(1, Math.round(totalDurationSec / 60)),
                stops: pendingStops.length,
              });
            } else {
              setRouteTotals(null);
            }
          }).catch(() => {
            if (routeRequestRef.current !== requestId || mapInst.current !== map) return;
            if (routeLineRef.current) { map.removeLayer(routeLineRef.current); routeLineRef.current = null; }
            routeLineRef.current = L.polyline(
              waypoints.map(w => [w.lat, w.lng] as [number, number]),
              { color, weight: 2.5, dashArray: '8 5', opacity: 0.75 }
            ).addTo(map);
            etaFromApiRef.current = false;
            const distKm = haversineKm(dLat, dLng, waypoints[1]?.lat ?? nDestLat, waypoints[1]?.lng ?? nDestLng);
            setEta({ distKm, etaMin: type === 'service' ? Math.max(1, Math.round(distKm * 2)) : null, fromApi: false });
          });
        }
      }

      // ── Fit bounds ──
      const points: [number, number][] = [[dLat, dLng]];
      if (!preTrip && destLat != null && destLng != null) points.push([Number(destLat), Number(destLng)]);
      if (order.pickup_lat != null && order.pickup_lng != null) points.push([Number(order.pickup_lat), Number(order.pickup_lng)]);
      // include stop coords in bounds
      if (!preTrip && order.order_stops) {
        order.order_stops.forEach(s => { if (s.lat != null && s.lng != null) points.push([Number(s.lat), Number(s.lng)]); });
      }
      if (points.length > 1) {
        // Solo encuadra al inicio y al cambiar de estado; después el mapa queda quieto y el vehículo se mueve
        const fitKey = String(order.status);
        if (fitKeyRef.current !== fitKey) {
          fitKeyRef.current = fitKey;
          map.fitBounds(L.latLngBounds(points), { padding: [60, 60], maxZoom: 16 });
        }
      } else {
        map.setView([dLat, dLng], 15);
      }
    }
    } catch (err) {
      console.error('[tracking] map effect error:', err);
    }

  }, [order, driverLoc, mapReady, type, getToken]);  

  // ── Haversine ETA (separate from map, no loop risk) ─────────────────────
  useEffect(() => {
    if (!driverLoc || etaFromApiRef.current) return;
    const order_ = order;
    if (!order_) return;
    const preTripEta = type !== 'service' && ['accepted', 'assigned', 'picking_up', 'at_pickup'].includes(String(order_.status)) && order_.pickup_lat != null && order_.pickup_lng != null;
    const destLat = Number((preTripEta ? order_.pickup_lat : (order_.delivery_lat ?? order_.client_lat)) ?? 0);
    const destLng = Number((preTripEta ? order_.pickup_lng : (order_.delivery_lng ?? order_.client_lng)) ?? 0);
    if (!destLat || !destLng) return;
    const dLat = Number(driverLoc.lat);
    const dLng = Number(driverLoc.lng);
    const distKm = haversineKm(dLat, dLng, destLat, destLng);
    setEta({ distKm, etaMin: type === 'service' ? Math.max(1, Math.round(distKm * 2)) : null, fromApi: false });
  }, [driverLoc, order, type]);

  const [arrivalAlertKey, setArrivalAlertKey] = useState<string | null>(null);
  const arrivalOrderKey = order && type !== 'service' ? `${order.id}:${order.accepted_by ?? ''}` : null;
  const arrivalStatus = order?.status ?? null;
  useEffect(() => {
    let distanceMeters: number | null = null;
    if (driverLoc && canAlertArrival(driverLoc.capturedAt, driverLoc.accuracy, locationClock) && order?.pickup_lat != null && order.pickup_lng != null) {
      const coords = [driverLoc.lat, driverLoc.lng, order.pickup_lat, order.pickup_lng].map(Number);
      if (coords.every(Number.isFinite)) {
        distanceMeters = conservativeArrivalDistance(haversineKm(coords[0], coords[1], coords[2], coords[3]) * 1000, driverLoc.accuracy);
      }
    }
    setArrivalAlertKey(current => nextArrivalAlert(current, arrivalOrderKey, arrivalStatus, distanceMeters));
  }, [driverLoc, order, arrivalOrderKey, arrivalStatus, locationClock]);

  useEffect(() => {
    if (!arrivalAlertKey || arrivalAlertKey !== arrivalOrderKey ||
        !arrivalStatus || !['accepted', 'assigned', 'picking_up'].includes(arrivalStatus)
        || !canAlertArrival(driverLoc?.capturedAt, driverLoc?.accuracy, locationClock)) return;
    playArrivingAlert();
    const timer = setInterval(playArrivingAlert, 3000);
    return () => clearInterval(timer);
  }, [arrivalAlertKey, arrivalOrderKey, arrivalStatus, driverLoc?.capturedAt, driverLoc?.accuracy, locationClock]);
  useEffect(() => {
    if (id) {
      fetchOrder();
      fetchDriverLoc();
    }
  }, [id, fetchOrder, fetchDriverLoc]);

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') { void fetchOrder(); void fetchDriverLoc(); }
    };
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, [fetchOrder, fetchDriverLoc]);

  // ── Polling ───────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!mapReady || !order) return;
    const isActive = STATUS_ACTIVE.has(order.status);
    if (!isActive) return;

    // Only refresh order STATUS — also poll driver location as fallback for broadcast failures
    intervalRef.current = setInterval(() => {
      fetchOrder();
      fetchDriverLoc();
    }, POLL_INTERVAL);

    return () => { if (intervalRef.current) clearInterval(intervalRef.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady, !!order, order?.status, fetchOrder, fetchDriverLoc]);

  // ── Supabase Broadcast subscription for real-time driver location ─────────
  // Listens to the channel `loc:driver:<email>` that the driver app broadcasts to.
  // Zero DB reads — pure websocket. Falls back to DB on first load via fetchDriverLoc.
  useEffect(() => {
    const driverEmail = order?.accepted_by;
    if (!driverEmail) return;
    if (!STATUS_ACTIVE.has(order?.status ?? '')) return;
    if (type !== 'service' && trackedDriverRef.current && trackedDriverRef.current !== driverEmail) {
      lastLiveLocationRef.current = null;
      lastLiveReceivedRef.current = 0;
      lastStoredAtRef.current = 0;
      lastStoredUpdateRef.current = 0;
      routeRequestRef.current += 1;
      lastRouteKey.current = '';
      fitKeyRef.current = '';
      driverMarkerRef.current?.remove();
      driverMarkerRef.current = null;
      if (routeLineRef.current && mapInst.current) mapInst.current.removeLayer(routeLineRef.current);
      routeLineRef.current = null;
      etaFromApiRef.current = false;
      setEta(null);
      setRouteTotals(null);
      setDriverLoc(null);
    }
    trackedDriverRef.current = driverEmail;
    // Only subscribe once per driver
    if (subscribedDriverRef.current === driverEmail) return;
    subscribedDriverRef.current = driverEmail;

    // Clean up any previous channel
    if (broadcastChRef.current) {
      supabase.removeChannel(broadcastChRef.current);
      broadcastChRef.current = null;
    }

    const ch = supabase.channel(`loc:driver:${driverEmail}`, {
      config: { broadcast: { self: false } },
    });

    ch.on('broadcast', { event: 'location' }, ({ payload }) => {
      if (trackedDriverRef.current !== driverEmail) return;
      const location = normalizeLiveLocation(payload ?? {});
      if (!location) return;
      if (payload?.capturedAt == null) {
        if (lastLiveLocationRef.current && isFreshLocation(lastLiveLocationRef.current)) return;
        lastLiveReceivedRef.current = Date.now();
        setDriverLoc({ lat: location.lat, lng: location.lng, capturedAt: null, updated_at: new Date().toISOString() });
        return;
      }
      if (!isFreshLocation(location) || !isNewerLocation(location, lastLiveLocationRef.current)) return;
      lastLiveLocationRef.current = location;
      lastLiveReceivedRef.current = Date.now();
      setDriverLoc({ ...location, updated_at: new Date(location.capturedAt).toISOString() });
    }).subscribe((status) => {
      // Fetch location immediately when subscription is established
      if (status === 'SUBSCRIBED') {
        fetchDriverLoc();
      }
    });

    broadcastChRef.current = ch;

    return () => {
      supabase.removeChannel(ch);
      broadcastChRef.current = null;
      subscribedDriverRef.current = '';
    };
  }, [order?.accepted_by, order?.status, fetchDriverLoc, type]);

  // ── Realtime: incoming chat messages → show toast + unread badge ────────────
  useEffect(() => {
    if (!myEmail || !id || !STATUS_ACTIVE.has(order?.status ?? '')) return;
    const filter = type === 'service' ? `job_id=eq.${id}` : `order_id=eq.${id}`;
    const ch = supabase
      .channel(`seguimiento-chat-${id}`)
      .on('postgres_changes', {
        event: 'INSERT', schema: 'public', table: 'chat_messages', filter,
      } as never, (payload: { new: { sender_email: string; sender_name: string | null; content: string } }) => {
        const msg = payload.new;
        if (msg.sender_email?.toLowerCase() === myEmail.toLowerCase()) return;
        if (chatOpen) return; // modal is open, messages load there
        setChatUnread(prev => prev + 1);
        playMessageAlert();
        if (chatToastTimerRef.current) clearTimeout(chatToastTimerRef.current);
        setChatToast({ from: msg.sender_name, text: msg.content.slice(0, 70) });
        chatToastTimerRef.current = setTimeout(() => setChatToast(null), 6000);
      })
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myEmail, id, type, order?.status]);

  // ── Realtime: order status changes → instant PIN validation update ────────
  useEffect(() => {
    if (!id) return;
    const ch = supabase
      .channel(`order-status-${id}`)
      .on('postgres_changes', {
        event: 'UPDATE', schema: 'public', table: 'orders', filter: `id=eq.${id}`,
      } as never, () => {
        fetchOrder();
      })
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const workerName   = order?.driver_name ?? (type === 'service' ? 'Técnico' : 'Conductor');
  const workerPhoto  = vehicle?.photo ?? order?.driver_photo ?? null;
  const workerRating = order?.driver_avg_rating ?? null;
  const st           = order ? statusLabel(order.status) : null;
  const isActive     = order ? STATUS_ACTIVE.has(order.status) : false;
  const preTripView  = !!order && type !== 'service' && ['accepted', 'assigned', 'picking_up', 'at_pickup'].includes(String(order.status));
  const locationQuality = type === 'service' ? 'fresh' : trackingLocationQuality(driverLoc?.capturedAt, driverLoc?.accuracy, locationClock);
  const etaLabel     = eta && isActive && locationQuality === 'fresh'
    ? (order?.status === 'at_pickup' ? 'Conductor en recogida'
      : arrivalAlertKey === arrivalOrderKey && arrivalAlertKey !== null && preTripView && canAlertArrival(driverLoc?.capturedAt, driverLoc?.accuracy, locationClock)
      ? 'Tu conductor está llegando'
      : eta.etaMin === null ? 'Tiempo de llegada no disponible'
      : `${preTripView ? 'Llega en' : 'Destino en'} ${eta.etaMin} min aprox.`)
    : null;
  const PICKUP_VALIDATED_STATUSES = ['in_transit', 'delivered', 'failed', 'returning', 'returned', 'driver_returning', 'return_delivered', 'return_rejected', 'driver_cancelled', 'client_confirmed'];
  const pickupValidated  = !!(order?.pickup_code  && PICKUP_VALIDATED_STATUSES.includes(order.status));
  const deliveryValidated = !!(order?.delivery_pin && ['delivered', 'client_confirmed'].includes(order.status));
  const priceVal     = order?.offer ?? order?.agreed_price ?? null;

  // ── Mandadito: upload payment proof ────────────────────────────────────────
  const handleProofSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setProofFile(file);
    const reader = new FileReader();
    reader.onload = ev => setProofPreview(ev.target?.result as string);
    reader.readAsDataURL(file);
  };

  const handleProofUpload = async () => {
    if (!proofFile || !order?.id) return;
    setUploadingProof(true);
    try {
      const reader = new FileReader();
      const base64 = await new Promise<string>((resolve, reject) => {
        reader.onload = ev => resolve((ev.target?.result as string).split(',')[1]);
        reader.onerror = reject;
        reader.readAsDataURL(proofFile);
      });
      const res = await authFetch('/api/upload-payment-proof', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_id: order.id, base64, mimeType: proofFile.type }),
      });
      if (res.ok) {
        setProofUploaded(true);
        setProofFile(null);
        setProofPreview(null);
      }
    } finally {
      setUploadingProof(false);
    }
  };

  // Auto-open payment modal when driver requests payment
  useEffect(() => {
    if (order?.order_type === 'mandadito' && order.status === 'awaiting_payment' && !proofUploaded && !order.payment_proof_url) {
      setShowPaymentModal(true);
    } else {
      setShowPaymentModal(false);
    }
  }, [order?.status, order?.order_type, order?.payment_proof_url, proofUploaded]);

  // ─── Render ───────────────────────────────────────────────────────────────
  // Si el driver canceló, el pedido se reabrió: volver a buscar conductor
  if (type === 'delivery' && order && ['pending', 'negotiating'].includes(order.status)) {
    return <SearchingDriver orderId={id} serviceLabel="Servicio" />;
  }
  return (
    <div style={{ height: '100dvh', display: 'flex', flexDirection: 'column', background: 'var(--background)', overflow: 'hidden', position: 'relative' }}>

      {/* ── Top bar (flotante sobre el mapa) ── */}
      <div style={{ position: 'absolute', top: 0, left: 0, right: 0, zIndex: 1001, display: 'flex', alignItems: 'center', gap: 10, padding: 'calc(env(safe-area-inset-top, 0px) + 12px) 12px 0', pointerEvents: 'none' }}>
        <button
          onClick={() => router.back()}
          aria-label="Volver"
          style={{ pointerEvents: 'auto', width: 42, height: 42, borderRadius: '50%', border: 'none', background: 'var(--sheet-bg)', color: 'var(--text-primary)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, boxShadow: '0 2px 10px rgba(0,0,0,0.3)' }}
        >
          <svg width="22" height="22" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M15 19l-7-7 7-7" /></svg>
        </button>
      </div>

      {/* ── Map ── */}
      <div style={mapFull ? { position: 'fixed', inset: 0, zIndex: 3000, background: 'var(--background)' } : { flex: 1, position: 'relative', minHeight: 0 }}>
        <div ref={mapRef} style={{ position: 'absolute', inset: 0 }} />

        <button
          onClick={() => setMapFull(v => !v)}
          aria-label={mapFull ? 'Salir de pantalla completa' : 'Mapa en pantalla completa'}
          style={{ position: 'absolute', top: mapFull ? 'calc(env(safe-area-inset-top, 0px) + 12px)' : 'calc(env(safe-area-inset-top, 0px) + 12px)', right: 12, zIndex: 1003, width: 42, height: 42, borderRadius: '50%', border: 'none', background: 'var(--sheet-bg)', color: 'var(--text-primary)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 2px 10px rgba(0,0,0,0.3)' }}
        >
          {mapFull ? (
            <svg width="20" height="20" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" /></svg>
          ) : (
            <svg width="20" height="20" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>
          )}
        </button>

        {mapReady && driverLoc && type !== 'service' && (
          <button
            onClick={() => {
              followDriverRef.current = true;
              setFollowingDriver(true);
              mapInst.current?.setView([driverLoc.lat, driverLoc.lng], Math.max(mapInst.current.getZoom(), 16), { animate: true });
            }}
            aria-label="Centrar en el conductor"
            aria-pressed={followingDriver}
            style={{ position: 'absolute', right: 12, bottom: 20, zIndex: 1003, width: 42, height: 42, borderRadius: '50%', border: followingDriver ? '2px solid #F5C518' : 'none', background: 'var(--sheet-bg)', color: 'var(--text-primary)', cursor: 'pointer', boxShadow: '0 2px 10px rgba(0,0,0,0.3)', fontSize: '1.2rem' }}
          >⌖</button>
        )}

        {/* ETA estilo Bolt/Uber */}
        {mapReady && etaLabel && (
          <div style={{ position: 'absolute', top: 'calc(env(safe-area-inset-top, 0px) + 12px)', left: '50%', transform: 'translateX(-50%)', zIndex: 1003, background: '#111827', color: '#fff', borderRadius: 22, padding: '9px 16px', fontWeight: 800, fontSize: '0.9rem', boxShadow: '0 2px 12px rgba(0,0,0,0.35)', whiteSpace: 'nowrap', pointerEvents: 'none' }}>
            {etaLabel}
          </div>
        )}

        {/* Spinner */}
        {!mapReady && (
          <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--background)', zIndex: 999 }}>
            <div style={{ width: 32, height: 32, border: '3px solid rgba(34,197,94,0.2)', borderTopColor: '#22c55e', borderRadius: '50%', animation: 'spin 0.8s linear infinite' }} />
            <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
          </div>
        )}

        {/* No GPS signal */}
        {mapReady && !driverLoc && isActive && !loading && (
          <div style={{ position: 'absolute', bottom: 12, left: '50%', transform: 'translateX(-50%)', zIndex: 1000, background: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(8px)', borderRadius: 12, padding: '8px 16px', border: '1px solid rgba(245,158,11,0.3)' }}>
            <span style={{ color: '#f59e0b', fontSize: '0.75rem', fontWeight: 600 }}>Esperando senal GPS…</span>
          </div>
        )}
        {mapReady && driverLoc && isActive && type !== 'service' && locationQuality !== 'fresh' && (
          <div role="status" style={{ position: 'absolute', bottom: 12, left: '50%', transform: 'translateX(-50%)', zIndex: 1000, background: 'rgba(0,0,0,0.75)', borderRadius: 12, padding: '8px 16px', color: '#f59e0b', fontSize: '0.75rem', fontWeight: 600, whiteSpace: 'nowrap' }}>
            {locationQuality === 'poor' ? 'Señal GPS imprecisa.' : locationQuality === 'unknown' ? 'Ubicación sin hora GPS confirmada.' : 'Última ubicación disponible. Esperando señal GPS…'}
          </div>
        )}
      </div>

      {/* ── Bottom info card ── */}
      {loading ? (
        <div style={{ flexShrink: 0, background: 'var(--sheet-bg)', borderTop: '1px solid var(--border-subtle)', padding: '14px 14px 18px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
            <div className="tuki-skeleton" style={{ width: 80, height: 24, borderRadius: 20 }} />
            <div style={{ marginLeft: 'auto' }}>
              <div className="tuki-skeleton" style={{ width: 70, height: 22, borderRadius: 8 }} />
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 10 }}>
            <div className="tuki-skeleton" style={{ width: 50, height: 50, borderRadius: '50%', flexShrink: 0 }} />
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div className="tuki-skeleton" style={{ width: '55%', height: 16, borderRadius: 6 }} />
              <div className="tuki-skeleton" style={{ width: '35%', height: 12, borderRadius: 6 }} />
            </div>
          </div>
          <div className="tuki-skeleton" style={{ width: '100%', height: 38, borderRadius: 10 }} />
        </div>
      ) : error && !order ? (
        <div style={{ flexShrink: 0, padding: 16, background: 'rgba(239,68,68,0.08)', borderTop: '1px solid rgba(239,68,68,0.15)', textAlign: 'center', color: '#f87171', fontSize: '0.85rem' }}>
          {error} — <button type="button" onClick={() => void fetchOrder()} style={{ textDecoration: 'underline' }}>Reintentar</button> — <Link href="/cliente" style={{ color: '#0ea5e9' }}>Volver al inicio</Link>
        </div>
      ) : order ? (
        <div style={{ flexShrink: 0, background: 'var(--sheet-bg)', borderTop: '1px solid var(--border-subtle)', borderRadius: '22px 22px 0 0', marginTop: -18, position: 'relative', zIndex: 1002, boxShadow: '0 -6px 20px rgba(0,0,0,0.25)', maxHeight: '62dvh', overflowY: 'auto', padding: '8px 14px 18px' }}>
          <div style={{ width: 40, height: 4, borderRadius: 4, background: 'var(--border-strong)', opacity: 0.6, margin: '0 auto 12px' }} />
          {error && <div role="alert" style={{ color: '#b45309', fontSize: '0.8rem', marginBottom: 8 }}>
            {error} Se muestra la última información disponible.{' '}
            <button type="button" onClick={() => void fetchOrder()} style={{ textDecoration: 'underline', fontWeight: 700 }}>Reintentar</button>
          </div>}

          {/* ── Status pill + price row ── */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
            {st && (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: `${st.color}18`, border: `1px solid ${st.color}50`, borderRadius: 20, padding: '4px 12px' }}>
                <span style={{ width: 6, height: 6, borderRadius: '50%', background: st.color, display: 'inline-block', boxShadow: `0 0 6px ${st.color}` }} />
                <span style={{ fontSize: '0.72rem', fontWeight: 800, color: st.color }}>{st.text}</span>
              </div>
            )}
            <div style={{ textAlign: 'right' }}>
              <div style={{ color: '#22c55e', fontWeight: 900, fontSize: '1.15rem', lineHeight: 1 }}>{fmtGs(priceVal)}</div>
              {order.type === 'service' && order.extra_charge != null && order.extra_charge > 0 && (
                <div style={{ color: '#f59e0b', fontWeight: 700, fontSize: '0.78rem', marginTop: 2 }}>+ {fmtGs(order.extra_charge)}</div>
              )}
              <div style={{ color: 'var(--text-muted)', fontSize: '0.6rem', marginTop: 1 }}>acordado</div>
            </div>
          </div>

          {/* ── Driver row ── */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 10 }}>
            {/* Avatar */}
            <div style={{ flexShrink: 0, position: 'relative' }}>
              {workerPhoto ? (
                <Image src={workerPhoto} alt={workerName} width={50} height={50} unoptimized
                  style={{ borderRadius: '50%', objectFit: 'cover', border: `2.5px solid ${type === 'service' ? '#8b5cf6' : '#22c55e'}`, boxShadow: `0 0 0 3px ${type === 'service' ? 'rgba(139,92,246,0.2)' : 'rgba(34,197,94,0.2)'}` }}
                />
              ) : (
                <div style={{ width: 50, height: 50, borderRadius: '50%', background: type === 'service' ? 'rgba(139,92,246,0.15)' : 'rgba(34,197,94,0.15)', border: `2.5px solid ${type === 'service' ? '#8b5cf6' : '#22c55e'}`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <Icon name={type === 'service' ? 'tool' : 'car'} size={18} color={type === 'service' ? '#8b5cf6' : '#22c55e'} />
                </div>
              )}
              {/* Live dot */}
              {isActive && <span style={{ position: 'absolute', bottom: 1, right: 1, width: 10, height: 10, borderRadius: '50%', background: locationQuality === 'fresh' && driverLoc ? '#22c55e' : '#f59e0b', border: '2px solid var(--sheet-bg)' }} />}
            </div>

            {/* Info */}
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ color: 'var(--text-primary)', fontWeight: 800, fontSize: '1rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{workerName}</div>
              {workerRating != null && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 3, marginTop: 2 }}>
                  {'★★★★★'.split('').map((_, i) => (
                    <span key={i} style={{ color: i < Math.round(Number(workerRating)) ? '#F5C518' : 'rgba(156,163,175,0.3)', fontSize: '0.75rem' }}>★</span>
                  ))}
                  <span style={{ color: 'var(--text-muted)', fontSize: '0.72rem', marginLeft: 2 }}>{Number(workerRating).toFixed(1)}</span>
                </div>
              )}
            </div>

            {/* Vehicle chips */}
            {vehicle && (vehicle.label || vehicle.brand || vehicle.plate) && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-end', flexShrink: 0 }}>
                {vehicle.label && (
                  <span style={{ background: 'var(--glass-card)', borderRadius: 99, padding: '2px 9px', fontSize: '0.68rem', color: 'var(--text-secondary)', fontWeight: 700 }}>{vehicle.label}</span>
                )}
                {vehicle.plate && (
                  <span style={{ background: 'rgba(59,130,246,0.13)', borderRadius: 99, padding: '2px 9px', fontSize: '0.68rem', color: '#93c5fd', fontWeight: 800, border: '1px solid rgba(59,130,246,0.25)', letterSpacing: '0.04em' }}>{vehicle.plate}</span>
                )}
                {vehicle.brand && !vehicle.plate && (
                  <span style={{ background: 'var(--glass-card)', borderRadius: 99, padding: '2px 9px', fontSize: '0.68rem', color: 'var(--text-secondary)', fontWeight: 600 }}>{vehicle.brand}</span>
                )}
              </div>
            )}
          </div>
          {type === 'delivery' && ['accepted', 'picking_up', 'at_pickup', 'in_transit', 'returning', 'driver_returning', 'delivered', 'commission_charged'].includes(order.status) && (() => {
            const steps = ['Asignado', 'En camino', 'En recogida', 'En viaje', 'Entregado'];
            const idx = order.status === 'accepted' ? 0 : order.status === 'picking_up' ? 1 : order.status === 'at_pickup' ? 2 : (order.status === 'delivered' || order.status === 'commission_charged') ? 4 : 3;
            return (
              <div style={{ display: 'flex', alignItems: 'flex-start', margin: '4px 0 6px' }}>
                {steps.map((label, i) => (
                  <div key={label} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', position: 'relative' }}>
                    {i > 0 && <div style={{ position: 'absolute', top: 6, right: '50%', width: '100%', height: 3, background: i <= idx ? '#22c55e' : 'var(--border-strong)', opacity: i <= idx ? 1 : 0.4 }} />}
                    <div style={{ position: 'relative', width: 15, height: 15, borderRadius: '50%', background: i <= idx ? '#22c55e' : 'var(--sheet-bg)', border: `2px solid ${i <= idx ? '#22c55e' : 'var(--border-strong)'}` }} />
                    <span style={{ marginTop: 4, fontSize: '0.62rem', fontWeight: i === idx ? 800 : 600, color: i <= idx ? 'var(--text-primary)' : 'var(--text-muted)' }}>{label}</span>
                  </div>
                ))}
              </div>
            );
          })()}

          {type === 'delivery' && (order.pickup_address || order.delivery_address) && (
            <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 5 }}>
              {order.pickup_address && (
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: '0.75rem' }}>
                  <span style={{ background: '#f59e0b', color: '#fff', borderRadius: 5, padding: '1px 6px', fontWeight: 700, flexShrink: 0 }}>A</span>
                  <span style={{ color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{order.pickup_address}</span>
                </div>
              )}
              {order.order_stops && order.order_stops.length > 0 && (
                <div style={{ borderRadius: 9, border: '1px solid rgba(245,158,11,0.3)', overflow: 'hidden' }}>
                  <button
                    onClick={() => setStopsOpen(v => !v)}
                    style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 6, background: 'rgba(245,158,11,0.1)', padding: '5px 9px', cursor: 'pointer', border: 'none' }}
                  >
                    <span style={{ display: 'inline-flex', color: '#fbbf24' }}>
                      <Icon name="package" size={12} color="#fbbf24" />
                    </span>
                    <span style={{ flex: 1, fontSize: '0.72rem', fontWeight: 800, color: '#fbbf24', textAlign: 'left' }}>
                      {order.order_stops.length} parada{order.order_stops.length !== 1 ? 's' : ''} de entrega
                    </span>
                    <span style={{ fontSize: '0.65rem', color: '#f59e0b', fontWeight: 700 }}>{stopsOpen ? '▲ cerrar' : '▼ ver todas'}</span>
                  </button>
                  {stopsOpen && (
                    <div style={{ maxHeight: 180, overflowY: 'auto', padding: '5px 9px 7px', display: 'flex', flexDirection: 'column', gap: 5, background: 'rgba(245,158,11,0.04)', WebkitOverflowScrolling: 'touch' as never }}>
                      {[...order.order_stops].sort((a, b) => a.sequence - b.sequence).map((s, i) => {
                        const isDone = s.status === 'delivered';
                        const isFailed = s.status === 'failed';
                        return (
                          <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
                            <div style={{ flexShrink: 0, width: 20, height: 20, borderRadius: '50%', background: isDone ? 'rgba(34,197,94,0.2)' : isFailed ? 'rgba(239,68,68,0.2)' : 'rgba(245,158,11,0.2)', border: `1px solid ${isDone ? '#22c55e' : isFailed ? '#ef4444' : 'rgba(245,158,11,0.5)'}`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.55rem', fontWeight: 900, color: isDone ? '#22c55e' : isFailed ? '#ef4444' : '#fbbf24', marginTop: 1 }}>
                              {isDone ? '✓' : isFailed ? '✗' : s.sequence}
                            </div>
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <span style={{ fontSize: '0.72rem', color: isDone ? '#4ade80' : isFailed ? '#f87171' : '#fde68a', lineHeight: 1.4, wordBreak: 'break-word' }}>{s.address}</span>
                              {isDone && <span style={{ fontSize: '0.6rem', color: '#4ade80', marginLeft: 4, fontWeight: 700 }}>Entregado</span>}
                              {isFailed && <span style={{ fontSize: '0.6rem', color: '#f87171', marginLeft: 4, fontWeight: 700 }}>Fallido</span>}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
              {order.delivery_address && (
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: '0.75rem' }}>
                  <span style={{ background: '#ef4444', color: '#fff', borderRadius: 5, padding: '1px 6px', fontWeight: 700, flexShrink: 0 }}>B</span>
                  <span style={{ color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{order.delivery_address}</span>
                </div>
              )}
            </div>
          )}

          {/* ── Mandadito: payment status badge (inline) ── */}
          {order.order_type === 'mandadito' && order.status === 'awaiting_payment' && (
            <div style={{ marginTop: 12 }}>
              {(order.payment_proof_url || proofUploaded) ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'rgba(34,197,94,0.10)', border: '1px solid rgba(34,197,94,0.35)', borderRadius: 12, padding: '10px 14px' }}>
                  <span style={{ fontSize: '1rem' }}>✅</span>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: '0.82rem', color: '#4ade80' }}>Comprobante enviado</div>
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: 1 }}>Esperando confirmación del conductor...</div>
                  </div>
                </div>
              ) : (
                <button
                  onClick={() => setShowPaymentModal(true)}
                  style={{ width: '100%', padding: '12px 16px', borderRadius: 12, border: '2px solid rgba(245,158,11,0.5)', background: 'rgba(245,158,11,0.08)', color: '#f59e0b', fontWeight: 800, fontSize: '0.88rem', cursor: 'pointer', textAlign: 'left', display: 'flex', alignItems: 'center', gap: 10 }}
                >
                  <span style={{ fontSize: '1.2rem' }}>💳</span>
                  <span>Ver datos y transferir al conductor</span>
                  <span style={{ marginLeft: 'auto', fontSize: '0.75rem' }}>›</span>
                </button>
              )}
            </div>
          )}

          {/* Mandadito: payment confirmed — driver confirmed, now going to buy */}
          {order.order_type === 'mandadito' && order.status === 'payment_confirmed' && (
            <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', gap: 10, background: 'rgba(34,197,94,0.08)', border: '1px solid rgba(34,197,94,0.3)', borderRadius: 12, padding: '10px 14px' }}>
              <span style={{ fontSize: '1.1rem' }}>✅</span>
              <div>
                <div style={{ fontWeight: 800, fontSize: '0.8rem', color: '#4ade80' }}>Pago confirmado por el conductor</div>
                <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: 1 }}>Tu conductor va a comprar tus productos</div>
              </div>
            </div>
          )}

          {/* ── PIN Codes (envio sender only) ── */}
          {order.order_type === 'envio' && myEmail && order.client_email?.toLowerCase() === myEmail.toLowerCase() && (order.pickup_code || order.delivery_pin) && (
            <div style={{ marginTop: 10, borderRadius: 12, border: '1.5px solid rgba(245,197,24,0.3)', overflow: 'hidden' }}>
              {/* Header row – always visible */}
              <button
                onClick={() => setPinsOpen(v => !v)}
                style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 12px', background: 'rgba(245,197,24,0.07)', border: 'none', cursor: 'pointer', gap: 8 }}
              >
                <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#F5C518', letterSpacing: '0.04em' }}>🔐 CÓDIGOS DE SEGURIDAD</span>
                <span style={{ fontSize: '0.7rem', color: '#F5C518' }}>{pinsOpen ? '▲' : '▼'}</span>
              </button>

              {/* Collapsed preview – always visible */}
              {!pinsOpen && (
                <div style={{ display: 'flex', gap: 6, padding: '6px 12px 8px', background: 'rgba(245,197,24,0.04)' }}>
                  {order.pickup_code && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, background: pickupValidated ? 'rgba(16,185,129,0.12)' : 'rgba(245,197,24,0.1)', border: `1px solid ${pickupValidated ? 'rgba(16,185,129,0.4)' : 'rgba(245,197,24,0.3)'}`, borderRadius: 8, padding: '4px 10px' }}>
                      {pickupValidated
                        ? <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#4ade80" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
                        : <span style={{ fontSize: '0.62rem' }}>🔑</span>}
                      <span style={{ fontSize: '0.95rem', fontWeight: 900, color: pickupValidated ? '#4ade80' : '#F5C518', letterSpacing: '0.25em', fontVariantNumeric: 'tabular-nums', opacity: pickupValidated ? 1 : 0.35 }}>{order.pickup_code}</span>
                    </div>
                  )}
                  {!order.is_multi_stop && order.delivery_pin && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, background: deliveryValidated ? 'rgba(16,185,129,0.15)' : 'rgba(16,185,129,0.08)', border: `1px solid ${deliveryValidated ? 'rgba(16,185,129,0.5)' : 'rgba(16,185,129,0.25)'}`, borderRadius: 8, padding: '4px 10px' }}>
                      {deliveryValidated
                        ? <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#4ade80" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
                        : <span style={{ fontSize: '0.62rem' }}>📦</span>}
                      <span style={{ fontSize: '0.95rem', fontWeight: 900, color: '#4ade80', letterSpacing: '0.25em', fontVariantNumeric: 'tabular-nums', opacity: deliveryValidated ? 1 : 0.35 }}>{order.delivery_pin}</span>
                    </div>
                  )}
                </div>
              )}

              {/* Expanded detail */}
              {pinsOpen && (
                <div style={{ padding: '10px 12px 12px', background: 'rgba(245,197,24,0.04)' }}>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {order.pickup_code && (
                      <div style={{ flex: 1, minWidth: 110, background: pickupValidated ? 'rgba(16,185,129,0.12)' : 'rgba(245,197,24,0.1)', border: `1px solid ${pickupValidated ? 'rgba(16,185,129,0.45)' : 'rgba(245,197,24,0.35)'}`, borderRadius: 10, padding: '8px 10px' }}>
                        <div style={{ fontSize: '0.63rem', color: '#94a3b8', marginBottom: 3 }}>🔑 Código de Retiro</div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <div style={{ fontSize: '1.3rem', fontWeight: 900, color: pickupValidated ? '#4ade80' : '#F5C518', letterSpacing: '0.3em', fontVariantNumeric: 'tabular-nums', opacity: pickupValidated ? 1 : 0.35 }}>{order.pickup_code}</div>
                          {pickupValidated && <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#4ade80" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>}
                        </div>
                        <div style={{ fontSize: '0.58rem', color: pickupValidated ? '#4ade80' : '#94a3b8', marginTop: 2 }}>{pickupValidated ? '✓ Código validado por el conductor' : 'Mostrá esto al conductor al retirar'}</div>
                      </div>
                    )}
                    {!order.is_multi_stop && order.delivery_pin && (
                      <div style={{ flex: 1, minWidth: 110, background: deliveryValidated ? 'rgba(16,185,129,0.15)' : 'rgba(16,185,129,0.08)', border: `1px solid ${deliveryValidated ? 'rgba(16,185,129,0.5)' : 'rgba(16,185,129,0.3)'}`, borderRadius: 10, padding: '8px 10px' }}>
                        <div style={{ fontSize: '0.63rem', color: '#94a3b8', marginBottom: 3 }}>📦 Código de Entrega</div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <div style={{ fontSize: '1.3rem', fontWeight: 900, color: '#4ade80', letterSpacing: '0.3em', fontVariantNumeric: 'tabular-nums', opacity: deliveryValidated ? 1 : 0.35 }}>{order.delivery_pin}</div>
                          {deliveryValidated && <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#4ade80" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>}
                        </div>
                        <div style={{ fontSize: '0.58rem', color: deliveryValidated ? '#4ade80' : '#94a3b8', marginTop: 2 }}>{deliveryValidated ? '✓ Entregado y confirmado' : 'Compartí con el receptor'}</div>
                        <a
                          href={`https://wa.me/?text=${encodeURIComponent(`Tu código de entrega TukiTask: ${order.delivery_pin}`)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{ display: 'inline-block', marginTop: 5, fontSize: '0.63rem', fontWeight: 700, color: '#25d366', textDecoration: 'none', background: 'rgba(37,211,102,0.1)', borderRadius: 6, padding: '2px 7px' }}
                        >
                          📲 Enviar por WhatsApp
                        </a>
                      </div>
                    )}
                  </div>
                  {/* Multi-stop per-stop PINs */}
                  {order.is_multi_stop && order.order_stops && order.order_stops.some(s => s.delivery_pin) && (
                    <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {order.order_stops.filter(s => s.delivery_pin).sort((a, b) => a.sequence - b.sequence).map((s, i) => (
                        <div key={i} style={{ background: 'rgba(16,185,129,0.08)', border: '1px solid rgba(16,185,129,0.3)', borderRadius: 10, padding: '7px 10px', display: 'flex', alignItems: 'center', gap: 10 }}>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontSize: '0.6rem', color: '#94a3b8', marginBottom: 1 }}>📦 Parada {s.sequence}</div>
                            <div style={{ fontSize: '0.65rem', color: '#cbd5e1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.address}</div>
                            <div style={{ fontSize: '1.1rem', fontWeight: 900, color: '#4ade80', letterSpacing: '0.3em' }}>{s.delivery_pin}</div>
                          </div>
                          <a
                            href={`https://wa.me/?text=${encodeURIComponent(`Tu código de entrega TukiTask (Parada ${s.sequence}): ${s.delivery_pin}`)}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{ fontSize: '0.63rem', fontWeight: 700, color: '#25d366', textDecoration: 'none', background: 'rgba(37,211,102,0.1)', borderRadius: 6, padding: '4px 7px', flexShrink: 0 }}
                          >
                            📲 WA
                          </a>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Chat + Back row */}
          <div style={{ display: 'flex', gap: 10, marginTop: 14, alignItems: 'center' }}>
            {isActive && (
              <button
                onClick={() => { setChatOpen(true); setChatUnread(0); }}
                style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: 6, padding: '10px 18px', borderRadius: 12, border: 'none', background: 'linear-gradient(135deg,#22c55e,#16a34a)', color: '#fff', fontWeight: 700, fontSize: '0.85rem', cursor: 'pointer', flexShrink: 0 }}
              >
                <Icon name="chat" size={16} color="#fff" /> Chat
                {chatUnread > 0 && (
                  <span style={{ position: 'absolute', top: -6, right: -6, background: '#ef4444', color: '#fff', borderRadius: '50%', minWidth: 18, height: 18, fontSize: '0.65rem', fontWeight: 900, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 3px' }}>{chatUnread}</span>
                )}
              </button>
            )}
            {isActive && vehicle?.phone && (
              <a
                href={`tel:${vehicle.phone}`}
                aria-label="Llamar"
                style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, padding: '10px 16px', borderRadius: 12, background: 'var(--glass-card)', color: 'var(--text-primary)', fontWeight: 700, fontSize: '0.85rem', textDecoration: 'none', flexShrink: 0 }}
              >
                📞 Llamar
              </a>
            )}
            {isActive && type === 'delivery' && (
              <button
                onClick={async () => {
                  try {
                    const res = await authFetch('/api/trip-share', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ order_id: id }),
                    });
                    const json = await res.json().catch(() => ({}));
                    if (!res.ok || !json.token) { window.alert(json.error || 'No se pudo generar el enlace.'); return; }
                    const url = `${window.location.origin}/seguimiento/${json.token}`;
                    if (navigator.share) { await navigator.share({ title: 'Seguí mi viaje en Tukitask', url }).catch(() => {}); }
                    else { await navigator.clipboard.writeText(url).catch(() => {}); window.alert('Enlace copiado:\n' + url); }
                  } catch { window.alert('No se pudo generar el enlace.'); }
                }}
                style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, padding: '10px 16px', borderRadius: 12, background: 'var(--glass-card)', color: 'var(--text-primary)', fontWeight: 700, fontSize: '0.85rem', border: 'none', cursor: 'pointer', flexShrink: 0 }}
              >
                🔗 Compartir
              </button>
            )}
            {isActive && type === 'delivery' && (
              <a
                href="tel:911"
                onClick={() => {
                  authFetch('/api/sos', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ order_id: id, lat: order?.client_lat ?? undefined, lng: order?.client_lng ?? undefined }),
                  }).catch(() => {});
                }}
                style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, padding: '10px 16px', borderRadius: 12, background: 'rgba(239,68,68,0.14)', boxShadow: '0 0 0 1px rgba(239,68,68,0.4)', color: '#f87171', fontWeight: 800, fontSize: '0.85rem', textDecoration: 'none', flexShrink: 0 }}
              >
                🆘 SOS
              </a>
            )}
          </div>
          {type === 'delivery' && order && ['accepted', 'picking_up'].includes(order.status) && (
            <button
              onClick={() => setCancelOpen(true)}
              style={{ width: '100%', marginTop: 12, padding: '12px', borderRadius: 12, border: '1px solid rgba(239,68,68,0.4)', background: 'rgba(239,68,68,0.08)', color: '#ef4444', fontWeight: 800, fontSize: '0.85rem', cursor: 'pointer' }}
            >
              Cancelar pedido
            </button>
          )}
        </div>
      ) : null}

      {order && order.status === 'in_transit' && order.finish_request_status === 'requested' && order.finish_request_amount != null && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 10002, background: 'rgba(0,0,0,0.65)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
          <div style={{ width: '100%', maxWidth: 480, background: 'var(--sheet-bg)', borderRadius: '20px 20px 0 0', padding: '20px 16px calc(env(safe-area-inset-bottom, 0px) + 16px)' }}>
            <div style={{ fontWeight: 800, fontSize: '1.05rem', color: 'var(--text-primary)', marginBottom: 4 }}>
              {order.finish_request_kind === 'extended' ? 'El viaje pasó el destino' : 'El conductor quiere finalizar aquí'}
            </div>
            <div style={{ fontSize: '0.84rem', color: 'var(--text-muted)', marginBottom: 12 }}>
              {order.finish_request_dist_m != null ? `Está a ${Number(order.finish_request_dist_m).toLocaleString('es-PY')} m del destino acordado. ` : ''}
              {order.finish_request_kind === 'extended' ? 'Se suma el tramo extra recorrido.' : 'Se ajusta el monto por lo recorrido.'}
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', padding: '12px 14px', borderRadius: 12, background: 'var(--glass-card)', border: '1px solid var(--border-strong)', marginBottom: 14 }}>
              <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                Acordado ₲{Number(order.offer ?? 0).toLocaleString('es-PY')}
              </span>
              <strong style={{ fontSize: '1.3rem', color: 'var(--text-primary)' }}>₲{Number(order.finish_request_amount).toLocaleString('es-PY')}</strong>
            </div>
            <div style={{ display: 'flex', gap: 10 }}>
              {(['reject', 'accept'] as const).map(act => (
                <button
                  key={act}
                  disabled={finishBusy}
                  onClick={async () => {
                    setFinishBusy(true);
                    try {
                      const res = await authFetch('/api/orders/finish-request', {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ order_id: id, action: act }),
                      });
                      if (!res.ok) window.alert('No se pudo enviar tu respuesta. Intentá de nuevo.');
                      await fetchOrder();
                    } catch { window.alert('No se pudo enviar tu respuesta. Intentá de nuevo.'); }
                    setFinishBusy(false);
                  }}
                  style={act === 'accept'
                    ? { flex: 1, padding: 14, borderRadius: 12, border: 'none', background: 'linear-gradient(135deg, #10b981, #059669)', color: '#fff', fontWeight: 800, cursor: 'pointer' }
                    : { flex: 1, padding: 14, borderRadius: 12, border: '1px solid var(--border-strong)', background: 'var(--glass-card)', color: 'var(--text-secondary)', fontWeight: 700, cursor: 'pointer' }}
                >{act === 'accept' ? 'Aceptar' : 'Seguir al destino'}</button>
              ))}
            </div>
          </div>
        </div>
      )}

      {cancelOpen && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 10001, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }} onClick={() => !cancelling && setCancelOpen(false)}>
          <div onClick={e => e.stopPropagation()} style={{ width: '100%', maxWidth: 480, background: 'var(--sheet-bg)', borderRadius: '20px 20px 0 0', padding: '20px 16px calc(env(safe-area-inset-bottom, 0px) + 16px)' }}>
            <div style={{ fontWeight: 800, fontSize: '1rem', color: 'var(--text-primary)', marginBottom: 4 }}>¿Por qué cancelás?</div>
            <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: 12 }}>El conductor será notificado.</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {['Cambié de opinión', 'El conductor tarda mucho', 'Me equivoqué en el pedido', 'Encontré otra opción'].map(r => (
                <button
                  key={r}
                  disabled={cancelling}
                  onClick={async () => {
                    setCancelling(true);
                    try {
                      const res = await authFetch('/api/orders', {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ order_id: id, status: 'cancelled', cancel_reason: r }),
                      });
                      if (res.ok) { router.replace('/cliente'); return; }
                      window.alert('No se pudo cancelar el pedido.');
                    } catch { window.alert('No se pudo cancelar el pedido.'); }
                    setCancelling(false);
                  }}
                  style={{ padding: '13px', borderRadius: 12, border: '1px solid var(--border-strong)', background: 'var(--glass-card)', color: 'var(--text-primary)', fontWeight: 700, fontSize: '0.88rem', cursor: 'pointer', textAlign: 'left' }}
                >{r}</button>
              ))}
              <button disabled={cancelling} onClick={() => setCancelOpen(false)} style={{ padding: '13px', borderRadius: 12, border: 'none', background: 'transparent', color: 'var(--text-muted)', fontWeight: 700, cursor: 'pointer' }}>Volver</button>
            </div>
          </div>
        </div>
      )}

      {/* ── Chat toast popup ── */}
      {chatToast && (type === 'service' || isActive) && (
        <div
          onClick={() => {
            if (chatToastTimerRef.current) clearTimeout(chatToastTimerRef.current);
            setChatToast(null);
            setChatUnread(0);
            setChatOpen(true);
          }}
          style={{
            position: 'fixed', top: 76, left: '50%', transform: 'translateX(-50%)',
            zIndex: 10000, width: 'calc(100% - 28px)', maxWidth: 400,
            background: '#0f2920', border: '1.5px solid rgba(34,197,94,0.55)',
            borderRadius: 18, padding: '12px 14px',
            display: 'flex', alignItems: 'center', gap: 12,
            boxShadow: '0 8px 32px rgba(0,0,0,0.75)',
            cursor: 'pointer',
          }}
        >
          <div style={{ width: 40, height: 40, borderRadius: '50%', background: 'linear-gradient(135deg,#22c55e,#1e293b)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1.2rem', flexShrink: 0 }}>💬</div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 800, color: '#4ade80', fontSize: '0.72rem', marginBottom: 2 }}>NUEVO MENSAJE · {type === 'service' ? 'TÉCNICO' : 'CONDUCTOR'}</div>
            <div style={{ fontWeight: 700, color: '#fff', fontSize: '0.88rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {chatToast.from ? `${chatToast.from}: ` : ''}{chatToast.text}
            </div>
          </div>
          <button
            onClick={e => { e.stopPropagation(); if (chatToastTimerRef.current) clearTimeout(chatToastTimerRef.current); setChatToast(null); }}
            style={{ background: 'rgba(255,255,255,0.08)', border: 'none', color: 'rgba(255,255,255,0.5)', borderRadius: '50%', width: 28, height: 28, fontSize: '0.8rem', cursor: 'pointer', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          >✕</button>
        </div>
      )}

      {/* ── Calificar al conductor al terminar el servicio ── */}
      {order && type === 'delivery' && !ratingDone && order.driver_rating == null && order.accepted_by
        && ['delivered', 'commission_charged', 'client_confirmed'].includes(order.status) && (
        <RatingModal
          title="¿Cómo fue tu servicio?"
          subtitle={workerName}
          avatarUrl={workerPhoto ?? undefined}
          avatarName={workerName}
          onSubmit={async (rating, note) => {
            const res = await authFetch('/api/orders/rate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ order_id: order.id, rated_by: 'client', rating, note }),
            });
            if (!res.ok && res.status !== 409) throw new Error('rate');
            setRatingDone(true);
            router.replace('/cliente');
          }}
          onClose={() => { setRatingDone(true); router.replace('/cliente'); }}
        />
      )}

      {/* ── Chat Modal ── */}
      {chatOpen && myEmail && (type === 'service' || isActive) && (
        <ChatModal
          open={chatOpen}
          onClose={() => { setChatOpen(false); setChatUnread(0); }}
          orderId={type === 'delivery' ? id : undefined}
          jobId={type === 'service' ? id : undefined}
          myEmail={myEmail}
          myName={myName}
          otherName={workerName}
          otherPhoto={workerPhoto}
          quickReplies={['Ya bajo', 'Esperame un momento', 'Estoy en la puerta', '¿Cuánto falta?', 'Gracias']}
        />
      )}

      {/* ── Mandadito: Payment Modal ─────────────────────────────────────── */}
      {showPaymentModal && order && (
        <div
          onClick={() => setShowPaymentModal(false)}
          style={{ position: 'fixed', inset: 0, zIndex: 9000, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{ width: '100%', maxWidth: 480, borderRadius: '20px 20px 0 0', background: 'var(--panel-bg, #1a1a2e)', padding: '0 0 env(safe-area-inset-bottom)', overflow: 'hidden', boxShadow: '0 -4px 40px rgba(0,0,0,0.5)' }}
          >
            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px 12px', borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
              <div>
                <div style={{ fontWeight: 800, fontSize: '1rem', color: 'var(--text-primary)' }}>💳 Transferí al conductor</div>
                <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: 2 }}>
                  Monto máximo: <strong style={{ color: '#f59e0b' }}>{order.max_budget != null ? `${Number(order.max_budget).toLocaleString('es-PY')} Gs` : '—'}</strong>
                </div>
              </div>
              <button
                onClick={() => setShowPaymentModal(false)}
                style={{ width: 32, height: 32, borderRadius: '50%', border: '1px solid rgba(255,255,255,0.15)', background: 'rgba(255,255,255,0.06)', color: 'var(--text-muted)', fontSize: '1rem', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              >
                ×
              </button>
            </div>

            <div style={{ padding: '16px 20px 20px', display: 'flex', flexDirection: 'column', gap: 14 }}>
              {/* Alias / phone */}
              {(() => {
                const paymentId = vehicle?.tigoMoneyAlias || vehicle?.phone;
                return paymentId ? (
                  <div style={{ background: 'rgba(245,158,11,0.1)', border: '2px solid rgba(245,158,11,0.4)', borderRadius: 14, padding: '14px 16px' }}>
                    <div style={{ fontSize: '0.65rem', fontWeight: 700, color: '#f59e0b', letterSpacing: '0.08em', marginBottom: 8 }}>NÚMERO / ALIAS DE TIGO MONEY:</div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                      <span style={{ fontSize: '1.5rem', fontWeight: 900, color: '#fbbf24', letterSpacing: '0.04em', flex: 1 }}>{paymentId}</span>
                      <button
                        onClick={() => navigator.clipboard?.writeText(paymentId).catch(() => {})}
                        style={{ padding: '7px 14px', borderRadius: 10, border: '1px solid rgba(245,158,11,0.5)', background: 'rgba(245,158,11,0.12)', color: '#f59e0b', fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer' }}
                      >
                        Copiar
                      </button>
                    </div>
                    <div style={{ marginTop: 10, fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                      Conductor: <strong style={{ color: 'var(--text-secondary)' }}>{workerName}</strong>
                    </div>
                    <a
                      href={`https://wa.me/${paymentId.replace(/\D/g, '')}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 8, background: 'rgba(37,211,102,0.12)', border: '1px solid rgba(37,211,102,0.3)', borderRadius: 10, padding: '8px 12px', textDecoration: 'none' }}
                    >
                      <span style={{ fontSize: '1.1rem' }}>💬</span>
                      <div>
                        <div style={{ fontWeight: 700, fontSize: '0.78rem', color: '#25d366' }}>Abrir WhatsApp</div>
                        <div style={{ fontSize: '0.65rem', color: 'var(--text-muted)' }}>Podés enviar el comprobante por chat</div>
                      </div>
                    </a>
                  </div>
                ) : (
                  <div style={{ background: 'rgba(245,158,11,0.07)', borderRadius: 12, padding: '12px 14px', fontSize: '0.8rem', color: 'var(--text-muted)', textAlign: 'center' }}>
                    El conductor no configuró su número de pago.<br />
                    <span style={{ fontWeight: 700 }}>Consultalo por el Chat.</span>
                  </div>
                );
              })()}

              {/* Shopping list */}
              {order.shopping_list && (
                <div style={{ background: 'rgba(255,255,255,0.04)', borderRadius: 10, padding: '10px 12px' }}>
                  <div style={{ fontSize: '0.65rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: 6, letterSpacing: '0.06em' }}>LISTA DE PRODUCTOS:</div>
                  <pre style={{ margin: 0, fontSize: '0.78rem', color: 'var(--text-secondary)', whiteSpace: 'pre-wrap', fontFamily: 'inherit', lineHeight: 1.6 }}>{order.shopping_list}</pre>
                </div>
              )}

              {/* Upload proof */}
              <div>
                <div style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-muted)', marginBottom: 8 }}>Después de transferir, subí el comprobante:</div>
                {proofPreview && (
                  <div style={{ marginBottom: 10, borderRadius: 12, overflow: 'hidden', border: '1px solid rgba(245,158,11,0.3)', maxHeight: 180, display: 'flex', justifyContent: 'center', background: '#0f172a' }}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={proofPreview} alt="Comprobante" style={{ maxHeight: 180, objectFit: 'contain', display: 'block' }} />
                  </div>
                )}
                <input
                  ref={proofInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  style={{ display: 'none' }}
                  onChange={handleProofSelect}
                />
                <div style={{ display: 'flex', gap: 10 }}>
                  <button
                    onClick={() => proofInputRef.current?.click()}
                    style={{ flex: 1, padding: '12px 8px', borderRadius: 12, border: '1.5px dashed rgba(245,158,11,0.5)', background: 'rgba(245,158,11,0.06)', color: '#f59e0b', fontWeight: 700, fontSize: '0.85rem', cursor: 'pointer' }}
                  >
                    {proofFile ? '📷 Cambiar foto' : '📷 Adjuntar comprobante'}
                  </button>
                  {proofFile && (
                    <button
                      onClick={async () => { await handleProofUpload(); setShowPaymentModal(false); }}
                      disabled={uploadingProof}
                      style={{ flex: 1, padding: '12px 8px', borderRadius: 12, border: 'none', background: uploadingProof ? 'rgba(34,197,94,0.3)' : 'linear-gradient(135deg,#22c55e,#16a34a)', color: '#fff', fontWeight: 800, fontSize: '0.85rem', cursor: uploadingProof ? 'not-allowed' : 'pointer', boxShadow: uploadingProof ? 'none' : '0 4px 14px rgba(34,197,94,0.35)' }}
                    >
                      {uploadingProof ? 'Enviando...' : '✓ Confirmar y enviar'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
