'use client';

import { useEffect, useRef, useState, useCallback } from 'react';
import { supabase } from '@/lib/supabaseClient';
import Image from 'next/image';
import { Icon } from '@/components/Icon';

// Leaflet — no WebGL required, works in all browsers
const DEFAULT_CENTER: [number, number] = [-25.2637, -57.5759]; // [lat, lng] Asunción
const DEFAULT_ZOOM = 11;
const ROUTE_MOVED_THRESHOLD_M = 50; // only re-fetch route if driver moved >50m

const INTERVAL_OPTIONS = [15, 30, 60] as const;
type Interval = typeof INTERVAL_OPTIONS[number];

type MapStyle = 'Map' | 'Satelite' | 'Noche';

const TILES: Record<MapStyle, { url: string; attr: string }> = {
  Map: {
    url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attr: '© OpenStreetMap',
  },
  Satelite: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attr: '© Esri',
  },
  Noche: {
    url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
    attr: '© CARTO',
  },
};

// ─── Types ───────────────────────────────────────────────────────────────────

interface LiveUser {
  id: string;
  email: string;
  role: 'driver' | 'tecnico';
  name: string;
  transport_mode: string | null;
  profile_photo: string | null;
  verified: boolean;
  lat: number | null;
  lng: number | null;
  updated_at: string | null;
  online: boolean;
  en_route: boolean;
  pickup: { lat: number; lng: number; address: string } | null;
  delivery: { lat: number; lng: number; address: string } | null;
  job_dest: { lat: number; lng: number; address: string } | null;
  is_multi_stop: boolean;
  stop_count: number | null;
  order_stops: { sequence: number; address: string; lat: number; lng: number; status: string }[] | null;
  banned: boolean;
  banned_until: string | null;
  suspended: boolean;
}

type ActionType = 'suspend' | 'block' | 'reactivate';

interface ConfirmDialog { user: LiveUser; action: ActionType; reason: string; }
interface CachedRoute {
  position: { lat: number; lng: number };
  signature: string;
  coords: Array<[number, number]>;
  routed: boolean;
  revision: number;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function markerColor(u: LiveUser) {
  if (u.banned || u.suspended) return '#ef4444';
  if (u.en_route) return '#22c55e';
  if (u.online) return '#0ea5e9';
  return '#94a3b8';
}

function statusLabel(u: LiveUser) {
  if (u.banned) return { text: 'Bloqueado', color: '#ef4444' };
  if (u.suspended) return { text: 'Suspendido', color: '#f59e0b' };
  if (!u.online) return { text: 'Offline', color: '#94a3b8' };
  if (u.en_route) return { text: 'En Ruta', color: '#22c55e' };
  return { text: 'Libre', color: '#0ea5e9' };
}

function timeAgo(iso: string | null) {
  if (!iso) return '';
  const timestamp = new Date(iso).getTime();
  if (!Number.isFinite(timestamp)) return '—';
  const s = Math.floor(Math.max(0, Date.now() - timestamp) / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h`;
}

function initials(name: string) {
  return name.split(' ').slice(0, 2).map(w => w[0]?.toUpperCase() ?? '').join('');
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char] ?? char);
}

function isStale(u: LiveUser): boolean {
  if (!u.online) return false;
  if (!u.updated_at) return true;
  const timestamp = new Date(u.updated_at).getTime();
  return !Number.isFinite(timestamp) || Date.now() - timestamp > 10 * 60 * 1000;
}

function effectiveColor(u: LiveUser): string {
  if (isStale(u)) return '#6b7280';
  return markerColor(u);
}

function haversineM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371000;
  const dLat = (b.lat - a.lat) * Math.PI / 180;
  const dLng = (b.lng - a.lng) * Math.PI / 180;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

function exportCSV(users: LiveUser[]) {
  const header = 'Nombre,Email,Rol,Estado,Lat,Lng,Última señal';
  const rows = users.map(u => {
    const st = statusLabel(u);
    return [
      `"${u.name}"`,
      u.email,
      u.role === 'driver' ? 'Conductor' : 'Técnico',
      isStale(u) ? 'Sin señal' : st.text,
      u.lat ?? '',
      u.lng ?? '',
      u.updated_at ? new Date(u.updated_at).toLocaleString('es-PY') : '',
    ].join(',');
  });
  const csv = [header, ...rows].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `ruta_vivo_${new Date().toISOString().slice(0, 16).replace('T', '_')}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

// ─── Component ───────────────────────────────────────────────────────────────

export default function RutaPage() {
  const mapRef = useRef<HTMLDivElement>(null);
  const mapInst = useRef<import('leaflet').Map | null>(null);
  const tileLayerRef = useRef<import('leaflet').TileLayer | null>(null);
  const markersRef = useRef<Map<string, import('leaflet').Marker>>(new Map());
  const linesRef = useRef<import('leaflet').Layer[]>([]);
  const initRef = useRef(false);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const leafletRef = useRef<typeof import('leaflet') | null>(null);
  const routeCacheRef = useRef<Map<string, CachedRoute>>(new Map());

  const [users, setUsers] = useState<LiveUser[]>([]);
  const [filtered, setFiltered] = useState<LiveUser[]>([]);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | 'driver' | 'tecnico'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'online' | 'offline' | 'en_route'>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmDialog | null>(null);
  const [actioning, setActioning] = useState(false);
  const [actionSuccess, setActionSuccess] = useState('');
  const [mapReady, setMapReady] = useState(false);
  const [mapStyle, setMapStyle] = useState<MapStyle>('Map');
  const [stats, setStats] = useState({ total: 0, online: 0, en_route: 0, free: 0, no_signal: 0, drivers: 0, tecnicos: 0 });
  const [refreshInterval, setRefreshInterval] = useState<Interval>(15);
  const [panelOpen, setPanelOpen] = useState(true);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [secondsAgo, setSecondsAgo] = useState(0);
  const selected = users.find(user => user.id === selectedId) ?? null;

  // ── Auth token ──────────────────────────────────────────────────────────────

  const getToken = useCallback(async () => {
    const { data: { session } } = await supabase.auth.getSession();
    return session?.access_token ?? '';
  }, []);

  // ── Live timer “hace Xs” ─────────────────────────────────────────────────

  useEffect(() => {
    if (!lastUpdated) return;
    setSecondsAgo(0);
    const t = setInterval(() => {
      setSecondsAgo(Math.floor((Date.now() - lastUpdated.getTime()) / 1000));
    }, 1000);
    return () => clearInterval(t);
  }, [lastUpdated]);

  // ── Fetch live data ─────────────────────────────────────────────────────────

  const fetchLive = useCallback(async () => {
    setLoading(true);
    try {
      const token = await getToken();
      const res = await fetch('/api/admin/ruta/live', {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || 'Error');
      const data: LiveUser[] = json.data || [];
      setUsers(data);
      setLastUpdated(new Date());
      setStats({
        total: data.length,
        online: data.filter(u => u.online).length,
        en_route: data.filter(u => u.en_route).length,
        free: data.filter(u => u.online && !u.en_route).length,
        no_signal: data.filter(isStale).length,
        drivers: data.filter(u => u.role === 'driver' && u.online).length,
        tecnicos: data.filter(u => u.role === 'tecnico' && u.online).length,
      });
      setError('');
      return data;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setLoading(false);
    }
  }, [getToken]);

  // ── Map init (Leaflet — no WebGL) ───────────────────────────────────────────

  useEffect(() => {
    if (!mapRef.current || initRef.current) return;
    initRef.current = true;
    let mounted = true;
    let resizeObserver: ResizeObserver | null = null;
    const markers = markersRef.current;

    (async () => {
      // Load Leaflet CSS
      if (!document.getElementById('leaflet-css')) {
        const link = document.createElement('link');
        link.id = 'leaflet-css';
        link.rel = 'stylesheet';
        link.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
        document.head.appendChild(link);
      }

      const L = (await import('leaflet')).default;
      leafletRef.current = L;

      // Fix default icon paths broken by bundlers
      const iconPrototype = L.Icon.Default.prototype as typeof L.Icon.Default.prototype & { _getIconUrl?: () => string };
      delete iconPrototype._getIconUrl;
      L.Icon.Default.mergeOptions({
        iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
        iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
        shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
      });

      if (!mounted || !mapRef.current) return;

      const map = L.map(mapRef.current, {
        center: DEFAULT_CENTER,
        zoom: DEFAULT_ZOOM,
        zoomControl: false,
      });

      L.control.zoom({ position: 'topright' }).addTo(map);
      L.control.attribution({ position: 'bottomright', prefix: false }).addTo(map);

      const tile = L.tileLayer(TILES['Map'].url, { attribution: TILES['Map'].attr, maxZoom: 19 });
      tile.addTo(map);
      tileLayerRef.current = tile;

      mapInst.current = map;

      // Resize on container size change
      resizeObserver = new ResizeObserver(() => map.invalidateSize());
      resizeObserver.observe(mapRef.current);

      if (mounted) setMapReady(true);
    })();

    return () => {
      mounted = false;
      resizeObserver?.disconnect();
      mapInst.current?.remove();
      mapInst.current = null;
      initRef.current = false;
      markers.clear();
      linesRef.current = [];
    };
  }, []);

  // ── Switch tile layer when mapStyle changes ─────────────────────────────────

  useEffect(() => {
    const map = mapInst.current;
    const L = leafletRef.current;
    if (!map || !L) return;
    if (tileLayerRef.current) { map.removeLayer(tileLayerRef.current); }
    const tile = L.tileLayer(TILES[mapStyle].url, { attribution: TILES[mapStyle].attr, maxZoom: 19 });
    tile.addTo(map);
    tileLayerRef.current = tile;
  }, [mapStyle]);

  // ── Update map markers ──────────────────────────────────────────────────────

  const updateMapMarkers = useCallback((data: LiveUser[]) => {
    const map = mapInst.current;
    const L = leafletRef.current;
    if (!map || !L) return;

    // Clear route lines
    linesRef.current.forEach(l => map.removeLayer(l));
    linesRef.current = [];

    const seen = new Set<string>();

    data.forEach(u => {
      if (!u.en_route) routeCacheRef.current.delete(u.id);
      if (u.lat == null || u.lng == null) return;
      seen.add(u.id);
      const color = effectiveColor(u);
      const stale = isStale(u);
      const inits = escapeHtml(initials(u.name) || (u.role === 'driver' ? 'D' : 'T'));

      const icon = L.divIcon({
        className: '',
        html: `<div style="position:relative;width:38px;">
          <div style="
            width:38px;height:38px;border-radius:50%;
            background:${color};color:#fff;
            display:flex;align-items:center;justify-content:center;
            font-weight:800;font-size:13px;
            border:3px solid ${stale ? '#f59e0b' : '#fff'};
            box-shadow:0 3px 12px rgba(0,0,0,0.35);
            cursor:pointer;
            opacity:${stale ? '0.7' : '1'};
          ">${inits}</div>
          ${stale ? '<div style="position:absolute;top:-3px;right:-3px;width:11px;height:11px;background:#f59e0b;border-radius:50%;border:2px solid #fff;"></div>' : ''}
          <div style="
            width:0;height:0;border-left:5px solid transparent;
            border-right:5px solid transparent;border-top:8px solid ${color};
            margin-left:14px;
          "></div>
        </div>`,
        iconSize: [38, 50],
        iconAnchor: [19, 50],
      });

      const st = statusLabel(u);
      const popupHtml = `<div style="min-width:165px;font-family:system-ui,sans-serif;line-height:1.4;">
        <div style="font-weight:700;font-size:13px;margin-bottom:2px;">${escapeHtml(u.name)}</div>
        <div style="font-size:11px;color:#666;margin-bottom:6px;">${escapeHtml(u.email)}</div>
        <div style="display:flex;align-items:center;gap:5px;margin-bottom:${stale ? '5px' : '0'};">
          <span style="width:8px;height:8px;border-radius:50%;background:${color};flex-shrink:0;display:inline-block;"></span>
          <span style="font-size:11px;font-weight:600;color:${stale ? '#6b7280' : st.color};">${stale ? 'Sin señal' : st.text}</span>
          <span style="font-size:10px;color:#999;">· ${u.role === 'driver' ? 'Conductor' : 'Técnico'}</span>
        </div>
        ${stale ? `<div style="font-size:10px;color:#f59e0b;font-weight:600;">Sin GPS +10 min · ultima: ${timeAgo(u.updated_at)}</div>` : ''}
      </div>`;

      if (markersRef.current.has(u.id)) {
        const m = markersRef.current.get(u.id);
        if (!m) return;
        m.setLatLng([u.lat, u.lng]);
        m.setIcon(icon);
        m.off('click');
        m.on('click', () => setSelectedId(u.id));
        m.unbindPopup();
        m.bindPopup(popupHtml, { maxWidth: 230 });
      } else {
        const m = L.marker([u.lat, u.lng], { icon })
          .addTo(map)
          .bindPopup(popupHtml, { maxWidth: 230 })
          .on('click', () => setSelectedId(u.id));
        markersRef.current.set(u.id, m);
      }

      // Route line A → stops → B (with position cache)
      if (u.en_route) {
        const dest = u.delivery || u.job_dest;
        if (dest) {
          const prev = routeCacheRef.current.get(u.id);
          const pendingStops = (u.order_stops || [])
            .filter((s) => s.status === 'pending')
            .sort((a, b) => a.sequence - b.sequence);
          const routeWaypoints: Array<{ lat: number; lng: number }> = [
            { lat: u.lat, lng: u.lng },
            ...pendingStops.map(s => ({ lat: s.lat, lng: s.lng })),
            { lat: dest.lat, lng: dest.lng },
          ];
          const routeSignature = JSON.stringify(routeWaypoints.slice(1));
          const currentPosition = { lat: u.lat, lng: u.lng };
          const moved = !prev
            || prev.signature !== routeSignature
            || haversineM(prev.position, currentPosition) > ROUTE_MOVED_THRESHOLD_M;
          const routeRevision = moved ? (prev?.revision ?? 0) + 1 : prev.revision;
          if (moved) {
            routeCacheRef.current.set(u.id, {
              position: currentPosition,
              signature: routeSignature,
              coords: routeWaypoints.map(point => [point.lat, point.lng]),
              routed: false,
              revision: routeRevision,
            });
          }

          // Pin A (origin)
          if (u.pickup) {
            const pinA = L.divIcon({
              className: '',
              html: `<div style="background:#f59e0b;color:#fff;font-size:11px;font-weight:700;padding:3px 8px;border-radius:8px;box-shadow:0 2px 6px rgba(0,0,0,0.3);">A</div>`,
              iconSize: [24, 24], iconAnchor: [12, 24],
            });
            linesRef.current.push(L.marker([u.pickup.lat, u.pickup.lng], { icon: pinA }).addTo(map));
          }

          // Intermediate stops P1..Pn (multi-stop orders)
          pendingStops.forEach((s, idx) => {
            const pinP = L.divIcon({
              className: '',
              html: `<div style="background:#8b5cf6;color:#fff;font-size:10px;font-weight:700;padding:2px 7px;border-radius:8px;box-shadow:0 2px 6px rgba(0,0,0,0.3);">P${idx + 1}</div>`,
              iconSize: [28, 20], iconAnchor: [14, 20],
            });
            linesRef.current.push(L.marker([s.lat, s.lng], { icon: pinP }).addTo(map));
          });

          // Pin B (destination)
          const pinB = L.divIcon({
            className: '',
            html: `<div style="background:#ef4444;color:#fff;font-size:11px;font-weight:700;padding:3px 8px;border-radius:8px;box-shadow:0 2px 6px rgba(0,0,0,0.3);">B</div>`,
            iconSize: [24, 24], iconAnchor: [12, 24],
          });
          linesRef.current.push(L.marker([dest.lat, dest.lng], { icon: pinB }).addTo(map));

          // Real road route: driver → pending stops → destination
          let fallbackLine: import('leaflet').Polyline | null = null;
          const cachedRoute = routeCacheRef.current.get(u.id);
          if (cachedRoute && cachedRoute.coords.length > 1) {
            fallbackLine = L.polyline(cachedRoute.coords, {
              color,
              weight: cachedRoute.routed ? 4 : 2,
              opacity: cachedRoute.routed ? 0.85 : 0.7,
              dashArray: cachedRoute.routed ? undefined : '6 4',
              lineJoin: 'round',
              lineCap: 'round',
            }).addTo(map);
            linesRef.current.push(fallbackLine);
          }

          // Fetch real road segments asynchronously — only if driver moved
          if (moved) {
            ;(async () => {
            try {
              const token = await getToken();
              const segmentCoords: Array<[number, number]> = [];
              let apiSuccess = false;

              for (let i = 0; i < routeWaypoints.length - 1; i++) {
                try {
                  const r = await fetch('/api/maps/directions', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                    body: JSON.stringify({ from: routeWaypoints[i], to: routeWaypoints[i + 1] }),
                  });
                  if (!r.ok) throw new Error('segment failed');
                  const json = await r.json();
                  if (json?.coords?.length > 1) {
                    const pts: Array<[number, number]> = json.coords.map((c: { lat: number; lng: number }) => [c.lat, c.lng] as [number, number]);
                    if (segmentCoords.length > 0) pts.shift(); // avoid duplicate junction point
                    segmentCoords.push(...pts);
                    apiSuccess = true;
                  } else {
                    if (segmentCoords.length === 0) segmentCoords.push([routeWaypoints[i].lat, routeWaypoints[i].lng]);
                    segmentCoords.push([routeWaypoints[i + 1].lat, routeWaypoints[i + 1].lng]);
                  }
                } catch {
                  if (segmentCoords.length === 0) segmentCoords.push([routeWaypoints[i].lat, routeWaypoints[i].lng]);
                  segmentCoords.push([routeWaypoints[i + 1].lat, routeWaypoints[i + 1].lng]);
                }
              }

              const latestRoute = routeCacheRef.current.get(u.id);
              if (segmentCoords.length > 1 && latestRoute?.revision === routeRevision && mapInst.current) {
                latestRoute.coords = segmentCoords;
                latestRoute.routed = apiSuccess;
                const previousLine = fallbackLine;
                if (previousLine && mapInst.current.hasLayer(previousLine)) mapInst.current.removeLayer(previousLine);
                const polyline = L.polyline(segmentCoords, {
                  color,
                  weight: apiSuccess ? 4 : 2,
                  opacity: apiSuccess ? 0.85 : 0.7,
                  dashArray: apiSuccess ? undefined : '6 4',
                  lineJoin: 'round',
                  lineCap: 'round',
                }).addTo(mapInst.current);
                linesRef.current.push(polyline);
              }
            } catch {
              const latestRoute = routeCacheRef.current.get(u.id);
              if (latestRoute?.revision === routeRevision && mapInst.current && !fallbackLine) {
                const fallback = L.polyline(
                  routeWaypoints.map(w => [w.lat, w.lng] as [number, number]),
                  { color, weight: 2, dashArray: '6 4', opacity: 0.7 }
                ).addTo(mapInst.current);
                linesRef.current.push(fallback);
              }
            }
          })();
          } // end if (moved)
        } else {
          routeCacheRef.current.delete(u.id);
        }
      }
    });

    // Remove stale markers
    markersRef.current.forEach((m, id) => {
      if (!seen.has(id)) { map.removeLayer(m); markersRef.current.delete(id); routeCacheRef.current.delete(id); }
    });
  }, [getToken]);

  // ── Polling ─────────────────────────────────────────────────────────────────

  useEffect(() => {
    const run = async () => {
      const data = await fetchLive();
      if (data && mapReady) updateMapMarkers(data);
    };
    run();
    intervalRef.current = setInterval(run, refreshInterval * 1000);
    return () => { if (intervalRef.current) clearInterval(intervalRef.current); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady, refreshInterval]);

  useEffect(() => {
    if (mapReady && users.length) updateMapMarkers(users);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [users, mapReady]);

  // ── Filter ──────────────────────────────────────────────────────────────────

  useEffect(() => {
    let list = users;
    if (search.trim()) {
      const q = search.toLocaleLowerCase('es-PY');
      list = list.filter(u => [
        u.email,
        u.name,
        u.role === 'driver' ? 'conductor' : 'tecnico técnico',
        u.transport_mode ?? '',
        isStale(u) ? 'sin señal' : statusLabel(u).text,
      ].join(' ').toLocaleLowerCase('es-PY').includes(q));
    }
    if (roleFilter !== 'all') list = list.filter(u => u.role === roleFilter);
    if (statusFilter === 'online') list = list.filter(u => u.online);
    if (statusFilter === 'offline') list = list.filter(u => !u.online);
    if (statusFilter === 'en_route') list = list.filter(u => u.en_route);
    setFiltered(list);
  }, [users, search, roleFilter, statusFilter]);

  // ── Focus user on map ───────────────────────────────────────────────────────

  const focusUser = useCallback((u: LiveUser) => {
    setSelectedId(u.id);
    if (mapInst.current && u.lat != null && u.lng != null) {
      mapInst.current.flyTo([u.lat, u.lng], 15, { duration: 0.8 });
      const marker = markersRef.current.get(u.id);
      if (marker) setTimeout(() => marker.openPopup(), 850);
    }
  }, []);

  // ── Action ───────────────────────────────────────────────────────────────────

  const executeAction = useCallback(async (c: ConfirmDialog) => {
    setActioning(true);
    try {
      const token = await getToken();
      const res = await fetch('/api/admin/ruta/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ user_id: c.user.id, action: c.action, reason: c.reason || undefined }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || 'Error');
      setActionSuccess(`${c.user.name}: ${c.action === 'suspend' ? 'Suspendido' : c.action === 'block' ? 'Bloqueado' : 'Reactivado'}`);
      setTimeout(() => setActionSuccess(''), 3000);
      const data = await fetchLive();
      if (data && mapReady) updateMapMarkers(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setTimeout(() => setError(''), 4000);
    } finally {
      setActioning(false);
      setConfirm(null);
    }
  }, [getToken, fetchLive, mapReady, updateMapMarkers]);

  // ─── Render ──────────────────────────────────────────────────────────────────

  return (
    <div className="flex flex-col bg-[#111827] -m-4 p-4 md:-m-6 md:p-6 md:rounded-2xl h-[calc(100dvh-76px)] min-h-[480px] md:h-[calc(100vh-88px)]">

      {/* ── Page title ── */}
      <div className="flex-shrink-0 flex items-center justify-between mb-4 gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-xl bg-emerald-500/15 flex items-center justify-center flex-shrink-0">
            <svg className="w-4 h-4 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 20l-5.447-2.724A1 1 0 013 16.382V5.618a1 1 0 011.447-.894L9 7m0 13l6-3m-6 3V7m6 10l4.553 2.276A1 1 0 0021 18.382V7.618a1 1 0 00-.553-.894L15 4m0 13V4m0 0L9 7" />
            </svg>
          </div>
          <div>
            <h1 className="text-lg font-bold text-white leading-tight">Ruta en Vivo</h1>
            <p className="text-white/30 text-xs">
              {lastUpdated
                ? `actualizado hace ${secondsAgo}s · ${lastUpdated.toLocaleTimeString('es-PY')}`
                : 'Conectando…'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {/* Refresh interval selector */}
          <div className="flex items-center gap-1.5 bg-white/5 border border-white/10 rounded-xl px-3 py-1.5">
            <span className="text-white/30 text-[10px] font-semibold uppercase tracking-wide">Cada</span>
            {INTERVAL_OPTIONS.map(s => (
              <button key={s} onClick={() => setRefreshInterval(s)}
                className={`px-2 py-0.5 rounded-lg text-xs font-bold transition-colors ${refreshInterval === s ? 'bg-emerald-500 text-white' : 'text-white/40 hover:text-white/70'}`}>
                {s}s
              </button>
            ))}
          </div>

          {/* Export CSV */}
          <button onClick={() => exportCSV(filtered)} disabled={!filtered.length}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white/50 hover:text-white text-xs font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
            </svg>
            CSV
          </button>

          {/* Refresh button */}
          <button
            onClick={() => fetchLive().then(d => { if (d && mapReady) updateMapMarkers(d); })}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white/50 hover:text-white text-xs font-semibold transition-colors"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
            {loading ? 'Actualizando…' : 'Actualizar'}
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
          </button>
        </div>
      </div>

      {/* ── Main area ── */}
      <div className="flex flex-1 flex-col lg:flex-row gap-3 lg:gap-4 min-h-0">

        {/* ── Map column ── */}
        <div className="flex-1 flex flex-col min-h-[320px] lg:min-h-0 gap-3">

          {/* Map container */}
          <div className="relative flex-1 rounded-2xl overflow-hidden shadow-2xl border border-white/10" style={{ minHeight: 0 }}>
            <div ref={mapRef} className="absolute inset-0" />

            {/* Map style switcher — top right inside map */}
            <div className="absolute top-3 right-3 z-[1000] flex rounded-xl overflow-hidden shadow-lg border border-white/20 backdrop-blur-md">
              {(['Map', 'Satelite', 'Noche'] as MapStyle[]).map(s => (
                <button
                  key={s}
                  onClick={() => setMapStyle(s)}
                  className={`px-3 py-1.5 text-xs font-semibold transition-colors ${
                    mapStyle === s
                      ? 'adm-keep-light bg-white text-gray-900'
                      : 'bg-black/50 text-white/70 hover:bg-white/20'
                  }`}
                >
                  {s === 'Map' ? 'Mapa' : s === 'Satelite' ? 'Satélite' : s}
                </button>
              ))}
            </div>

            {/* Centrar todos + toggle panel — top left inside map */}
            <div className="absolute top-3 left-3 z-[1000] flex gap-2">
              <button
                onClick={() => {
                  const pts = users.filter(u => u.lat != null && u.lng != null);
                  if (pts.length && mapInst.current && leafletRef.current) {
                    const L = leafletRef.current;
                    mapInst.current.fitBounds(
                      L.latLngBounds(pts.map((u: LiveUser) => [u.lat!, u.lng!])),
                      { padding: [50, 50] }
                    );
                  }
                }}
                title="Centrar todos los conductores"
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-black/60 text-white/80 hover:bg-black/80 border border-white/20 backdrop-blur-md shadow-lg transition-colors"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5v-4m0 4h-4m4 0l-5-5" />
                </svg>
                Centrar
              </button>
              <button onClick={() => setPanelOpen(p => !p)} title={panelOpen ? 'Ocultar panel' : 'Mostrar panel'}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-black/60 text-white/80 hover:bg-black/80 border border-white/20 backdrop-blur-md shadow-lg transition-colors">
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  {panelOpen
                    ? <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 5l7 7-7 7M5 5l7 7-7 7" />
                    : <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 19l-7-7 7-7m8 14l-7-7 7-7" />}
                </svg>
                {panelOpen ? 'Ocultar' : 'Panel'}
              </button>
            </div>

            {/* Stats overlay — bottom center inside map */}
            <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-[1000]">
              <div className="flex items-center gap-3 sm:gap-5 bg-white/92 backdrop-blur-md rounded-2xl px-3 sm:px-6 py-2.5 sm:py-3 shadow-xl border border-white/50 flex-wrap justify-center">
                {[
                  { value: stats.total,    label: 'TOTAL',    color: '#6366f1' },
                  { value: stats.en_route, label: 'EN RUTA',  color: '#22c55e' },
                  { value: stats.free,     label: 'LIBRES',   color: '#0ea5e9' },
                  { value: stats.no_signal, label: 'SIN GPS', color: '#f59e0b' },
                  { value: stats.drivers,  label: 'CONDUCT.', color: '#f59e0b' },
                  { value: stats.tecnicos, label: 'TÉCNICOS', color: '#a78bfa' },
                ].map(s => (
                  <div key={s.label} className="text-center min-w-[44px]">
                    <div className="text-xl font-black leading-none" style={{ color: s.color }}>{s.value}</div>
                    <div className="text-[9px] font-bold text-gray-500 tracking-widest mt-1">{s.label}</div>
                  </div>
                ))}
              </div>
            </div>

            {/* Spinner */}
            {!mapReady && (
              <div className="absolute inset-0 flex items-center justify-center bg-gray-100 z-[999]">
                <div className="w-8 h-8 border-3 border-emerald-400/30 border-t-emerald-400 rounded-full animate-spin" />
              </div>
            )}
          </div>
        </div>

        {/* ── Right panel (collapsible) ── */}
        {panelOpen && (
        <div className="w-full lg:w-80 flex flex-col min-h-0 max-h-[34vh] lg:max-h-none">

          {/* Search + filters */}
          <div className="flex-shrink-0 space-y-2 mb-3">
            <div className="relative">
              <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-white/30" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
              </svg>
              <input
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Nombre, email o estado…"
                className="w-full bg-white/5 border border-white/10 rounded-xl pl-8 pr-3 py-2 text-sm text-white placeholder-white/25 focus:outline-none focus:border-white/25 transition-colors"
              />
            </div>
            <div className="flex gap-1.5">
              {(['all', 'driver', 'tecnico'] as const).map(r => (
                <button
                  key={r}
                  onClick={() => setRoleFilter(r)}
                  className={`flex-1 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    roleFilter === r
                      ? 'bg-white/15 text-white'
                      : 'bg-white/4 text-white/40 hover:bg-white/8'
                  }`}
                >
                  {r === 'all' ? 'Todos' : r === 'driver' ? 'Conductor' : 'Técnico'}
                </button>
              ))}
            </div>
            <div className="flex gap-1.5">
              {(['all', 'online', 'en_route', 'offline'] as const).map(s => (
                <button
                  key={s}
                  onClick={() => setStatusFilter(s)}
                  className={`flex-1 py-1.5 rounded-lg text-[10px] font-semibold transition-colors ${
                    statusFilter === s
                      ? 'bg-white/15 text-white'
                      : 'bg-white/4 text-white/40 hover:bg-white/8'
                  }`}
                >
                  {s === 'all' ? 'Todos' : s === 'online' ? 'Online' : s === 'en_route' ? 'En Ruta' : 'Offline'}
                </button>
              ))}
            </div>
            <div className="flex items-center justify-between px-0.5">
              <span className="text-white/25 text-xs">{filtered.length} de {users.length}</span>
              <span className="flex items-center gap-1 text-xs text-emerald-400">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                En vivo · {refreshInterval}s
              </span>
            </div>
          </div>

          {/* Driver cards list */}
          <div className="flex-1 overflow-y-auto space-y-2">
            {error && (
              <div className="rounded-xl bg-red-500/10 border border-red-500/20 px-3 py-2.5 text-xs text-red-400">{error}</div>
            )}
            {loading && !users.length && Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="h-16 rounded-xl bg-white/5 animate-pulse" />
            ))}

            {filtered.map(u => {
              const st = statusLabel(u);
              const stale = isStale(u);
              const isSelected = selected?.id === u.id;
              return (
                <div
                  key={u.id}
                  onClick={() => focusUser(u)}
                  className={`rounded-xl border cursor-pointer transition-all ${
                    isSelected
                      ? 'border-emerald-400/40 bg-emerald-400/5 shadow-lg'
                      : 'border-white/8 bg-white/3 hover:bg-white/6 hover:border-white/15'
                  }`}
                >
                  <div className="flex items-center gap-3 p-3">
                    {/* Avatar */}
                    <div className="relative flex-shrink-0">
                      {u.profile_photo ? (
                        <Image
                          src={u.profile_photo}
                          alt={u.name}
                          width={40}
                          height={40}
                          className="w-10 h-10 rounded-full object-cover"
                          style={{ border: `2px solid ${effectiveColor(u)}` }}
                          unoptimized
                        />
                      ) : (
                        <div
                          className="w-10 h-10 rounded-full flex items-center justify-center text-white font-bold text-sm"
                          style={{ background: effectiveColor(u) + '33', border: `2px solid ${effectiveColor(u)}` }}
                        >
                          {initials(u.name) || (u.role === 'driver' ? 'D' : 'T')}
                        </div>
                      )}
                      {/* Online dot */}
                      <span
                        className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-[#1d2327]"
                        style={{ background: stale ? '#f59e0b' : u.online ? '#22c55e' : '#6b7280' }}
                      />
                    </div>

                    {/* Info */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-white text-sm font-semibold truncate">{u.name}</span>
                        <span className="text-white/25 text-[10px] flex-shrink-0">{timeAgo(u.updated_at)}</span>
                      </div>
                      <p className="text-white/35 text-[11px] truncate">{u.email}</p>
                      <div className="flex items-center gap-1.5 mt-1">
                        <span
                          className="inline-flex items-center gap-1 text-[10px] font-semibold"
                          style={{ color: stale ? '#f59e0b' : st.color }}
                        >
                          <span className="w-1.5 h-1.5 rounded-full inline-block" style={{ background: stale ? '#f59e0b' : st.color }} />
                          {stale ? 'Sin señal' : st.text}
                        </span>
                        <span className="text-white/20 text-[10px]">·</span>
                        <span className="text-white/35 text-[10px]">
                          {u.role === 'driver' ? 'Conductor' : 'Técnico'}
                          {u.transport_mode ? ` · ${u.transport_mode}` : ''}
                        </span>
                      </div>
                    </div>

                    {/* Toggle (visual indicator) */}
                    <div className="flex-shrink-0">
                      <div
                        className="w-9 h-5 rounded-full relative transition-colors"
                        style={{ background: u.online ? '#22c55e' : '#374151' }}
                      >
                        <div
                          className="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all"
                          style={{ left: u.online ? '18px' : '2px' }}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Expanded: route + action buttons */}
                  {isSelected && (
                    <div className="px-3 pb-3 border-t border-white/8 mt-0 pt-3">
                      {/* Route A→B */}
                      {u.en_route && (
                        <div className="space-y-1.5 mb-3">
                          {u.pickup && (
                            <div className="flex items-start gap-2 text-xs">
                              <span className="w-5 h-5 rounded-md bg-yellow-500/20 text-yellow-400 flex items-center justify-center font-bold flex-shrink-0 text-[10px]">A</span>
                              <span className="text-white/45 leading-tight truncate">{u.pickup.address || `${u.pickup.lat.toFixed(4)}, ${u.pickup.lng.toFixed(4)}`}</span>
                            </div>
                          )}
                          {(u.delivery || u.job_dest) && (
                            <div className="flex items-start gap-2 text-xs">
                              <span className="w-5 h-5 rounded-md bg-red-500/20 text-red-400 flex items-center justify-center font-bold flex-shrink-0 text-[10px]">B</span>
                              <span className="text-white/45 leading-tight truncate">
                                {(u.delivery || u.job_dest)?.address || `${(u.delivery || u.job_dest)?.lat.toFixed(4)}, ${(u.delivery || u.job_dest)?.lng.toFixed(4)}`}
                              </span>
                            </div>
                          )}
                          {!!u.order_stops?.length && (
                            <div className="space-y-1 border-t border-white/8 pt-2 mt-2">
                              <p className="text-[10px] uppercase tracking-wide text-white/35">Paradas del recorrido</p>
                              {[...u.order_stops].sort((a, b) => a.sequence - b.sequence).map(stop => (
                                <div key={stop.sequence} className="flex items-center justify-between gap-2 text-[11px]">
                                  <span className="min-w-0 truncate text-white/55">P{stop.sequence} · {stop.address || `${stop.lat.toFixed(4)}, ${stop.lng.toFixed(4)}`}</span>
                                  <span className={stop.status === 'pending' ? 'shrink-0 text-amber-300' : 'shrink-0 text-emerald-300'}>
                                    {stop.status === 'pending' ? 'Pendiente' : stop.status === 'completed' ? 'Completada' : stop.status}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-2 mb-3 rounded-lg bg-white/[0.03] p-2.5">
                        <div>
                          <p className="text-[9px] uppercase tracking-wide text-white/30">Última señal</p>
                          <p className={`mt-0.5 text-[11px] font-semibold ${stale ? 'text-amber-300' : 'text-white/70'}`}>
                            {u.updated_at ? `Hace ${timeAgo(u.updated_at)}` : 'Sin datos GPS'}
                          </p>
                        </div>
                        <div>
                          <p className="text-[9px] uppercase tracking-wide text-white/30">Coordenadas</p>
                          <p className="mt-0.5 text-[11px] font-semibold text-white/70">
                            {u.lat != null && u.lng != null ? `${u.lat.toFixed(4)}, ${u.lng.toFixed(4)}` : 'Sin ubicación'}
                          </p>
                        </div>
                      </div>

                      {/* Action buttons */}
                      <div className="flex gap-2">
                        {!u.banned && !u.suspended ? (
                          <>
                            <button
                              onClick={e => { e.stopPropagation(); setConfirm({ user: u, action: 'suspend', reason: '' }); }}
                              className="flex-1 py-1.5 rounded-lg text-xs font-semibold bg-yellow-500/10 text-yellow-400 hover:bg-yellow-500/20 border border-yellow-500/20 transition-colors"
                            >
                              Suspender
                            </button>
                            <button
                              onClick={e => { e.stopPropagation(); setConfirm({ user: u, action: 'block', reason: '' }); }}
                              className="flex-1 py-1.5 rounded-lg text-xs font-semibold bg-red-500/10 text-red-400 hover:bg-red-500/20 border border-red-500/20 transition-colors"
                            >
                              Bloquear
                            </button>
                          </>
                        ) : (
                          <button
                            onClick={e => { e.stopPropagation(); setConfirm({ user: u, action: 'reactivate', reason: '' }); }}
                            className="flex-1 py-1.5 rounded-lg text-xs font-semibold bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20 border border-emerald-500/20 transition-colors"
                          >
                            Reactivar
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {!loading && !filtered.length && !error && (
              <div className="flex flex-col items-center py-10 text-white/25">
                <svg className="w-8 h-8 mb-2 opacity-40" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
                </svg>
                <p className="text-xs">Sin resultados</p>
              </div>
            )}
          </div>
        </div>
        )} {/* end panelOpen */}
      </div>
      {actionSuccess && (
        <div className="fixed bottom-6 right-6 z-50 bg-emerald-500/20 border border-emerald-500/30 text-emerald-300 px-5 py-3 rounded-xl text-sm shadow-xl backdrop-blur-sm">
          <span className="inline-flex items-center gap-2">
            <Icon name="check" size={14} />
            {actionSuccess}
          </span>
        </div>
      )}

      {/* ── Confirm dialog ── */}
      {confirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm"
          onClick={() => !actioning && setConfirm(null)}
        >
          <div
            className="bg-[#1e1e2e] border border-white/10 rounded-2xl p-6 shadow-2xl w-full max-w-sm mx-4"
            onClick={e => e.stopPropagation()}
          >
            <div className="text-center mb-5">
              <div className={`w-14 h-14 rounded-2xl mx-auto flex items-center justify-center mb-4 text-2xl
                ${confirm.action === 'block' ? 'bg-red-500/15' : confirm.action === 'suspend' ? 'bg-yellow-500/15' : 'bg-emerald-500/15'}`}>
                <Icon name={confirm.action === 'block' ? 'x' : confirm.action === 'suspend' ? 'clock' : 'check'} size={22} />
              </div>
              <h3 className="text-white font-bold text-base">
                {confirm.action === 'block' ? 'Bloquear usuario' : confirm.action === 'suspend' ? 'Suspender 30 días' : 'Reactivar usuario'}
              </h3>
              <p className="text-white/50 text-xs mt-1 leading-relaxed">
                {confirm.action === 'block' ? 'Bloqueo permanente. No podrá ingresar.' :
                  confirm.action === 'suspend' ? 'El usuario no podrá operar por 30 días.' :
                    'Se levantarán todas las restricciones.'}
              </p>
              <p className="text-white/70 text-sm mt-3 font-semibold">{confirm.user.name}</p>
              <p className="text-white/35 text-xs">{confirm.user.email}</p>
            </div>

            {/* Reason input (suspend + block only) */}
            {confirm.action !== 'reactivate' && (
              <div className="mb-4">
                <label className="block text-white/40 text-xs font-semibold mb-1.5 uppercase tracking-wide">
                  Motivo (opcional)
                </label>
                <textarea
                  value={confirm.reason}
                  onChange={e => setConfirm(c => c ? { ...c, reason: e.target.value } : c)}
                  rows={2}
                  placeholder={confirm.action === 'block' ? 'Ej: Fraude confirmado…' : 'Ej: Conducta inapropiada…'}
                  className="w-full bg-white/5 border border-white/10 rounded-xl px-3 py-2 text-sm text-white placeholder-white/20 focus:outline-none focus:border-white/25 resize-none transition-colors"
                />
              </div>
            )}

            <div className="flex gap-3">
              <button
                onClick={() => setConfirm(null)}
                disabled={actioning}
                className="flex-1 py-2.5 rounded-xl border border-white/10 text-white/50 hover:bg-white/5 text-sm font-semibold transition-colors disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                onClick={() => executeAction(confirm)}
                disabled={actioning}
                className={`flex-1 py-2.5 rounded-xl text-white text-sm font-bold transition-colors disabled:opacity-60
                  ${confirm.action === 'block' ? 'bg-red-600 hover:bg-red-500' :
                    confirm.action === 'suspend' ? 'bg-yellow-600 hover:bg-yellow-500' :
                      'bg-emerald-600 hover:bg-emerald-500'}`}
              >
                {actioning ? (
                  <span className="flex items-center justify-center gap-2">
                    <span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    Procesando…
                  </span>
                ) : (
                  confirm.action === 'block' ? 'Bloquear' :
                    confirm.action === 'suspend' ? 'Suspender' : 'Reactivar'
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
