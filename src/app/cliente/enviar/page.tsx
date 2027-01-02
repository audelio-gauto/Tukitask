"use client";
import { useState, useRef, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import { useClientContext } from '../context';
import { authFetch } from '@/lib/authFetch';
import { supabase } from '@/lib/supabaseClient';
import { haversineKm, nearestNeighborSort } from '@/lib/geo';
import { Icon } from '@/components/Icon';
import SearchingDriver from '../components/SearchingDriver';
import { vehicleAvailability, type DriverLookupStatus } from './vehicleAvailability';
import { isValidContactPhone, serviceRequestIssue } from './serviceRequest';

const MapboxSearch = dynamic(() => import('../components/MapboxSearch'), { ssr: false });
const LocationPicker = dynamic(() => import('../components/LocationPicker'), { ssr: false });
const RoutePreviewMap = dynamic(() => import('../components/RoutePreviewMap'), { ssr: false });

const NO_NEARBY_DRIVERS: Array<{ vehicle_type: string; lat: number; lng: number }> = [];
const SERVICE_NOTE_MAX_LENGTH = 1000;
const SERVICE_NOTES = {
  viaje: {
    placeholder: 'Ej.: Te espero en la entrada principal',
    suggestions: ['Llevo equipaje', 'Viajo con mascota', 'Somos 2 pasajeros'],
  },
  envio: {
    placeholder: 'Ej.: Paquete pequeño; entregar en recepción',
    suggestions: ['Paquete frágil', 'Llamar antes de entregar', 'Retirar en recepción'],
  },
  flete: {
    placeholder: 'Ej.: Muebles, tamaño aproximado y ayuda necesaria para cargar',
    suggestions: ['Necesito ayuda para cargar', 'Hay escaleras', 'Carga frágil'],
  },
  mandadito: {
    placeholder: 'Ej.: Llamar si algún producto no está disponible',
    suggestions: ['Llamar si no hay stock', 'Entregar en portería'],
  },
} as const;
const REMIS_MOTO_NOTE = {
  placeholder: 'Ej.: Te espero en la entrada principal',
  suggestions: ['Llevo mochila', 'Te espero en la entrada', 'Necesito casco'],
} as const;

const vehicleTypes = [
  { value: 'moto', label: 'Moto', sub: 'Paquetes pequeños', icon: 'bolt', priceHint: 'Más económico' },
  { value: 'auto', label: 'Auto', sub: 'Mayor capacidad', icon: 'car', priceHint: 'Cómodo y seguro' },
  { value: 'motocarro', label: 'Moto Carro', sub: 'Carga mediana, mudanza', icon: 'truck', priceHint: 'Carga mediana' },
  { value: 'camion2t', label: 'Camion flete', sub: 'Carga mediana, pesada, mudanza', icon: 'truck', priceHint: 'Mudanzas y fletes' },
];

// Carrusel estilo Bolt: cada tarjeta fija el mismo orderType + vehicleType que ya existían.
// Poner en false para volver al selector anterior (servicio y luego vehículo).
const USE_CATEGORY_CAROUSEL = true;
const serviceCategories = [
  { key: 'viaje-auto', orderType: 'viaje', vehicle: 'auto', label: 'Remis Auto', cta: 'Remis Auto', icon: 'car' },
  { key: 'viaje-moto', orderType: 'viaje', vehicle: 'moto', label: 'Remis Moto', cta: 'Remis Moto', icon: 'bolt' },
  { key: 'envio-moto', orderType: 'envio', vehicle: 'moto', label: 'Envío Moto', cta: 'Envío Moto', icon: 'package' },
  { key: 'envio-auto', orderType: 'envio', vehicle: 'auto', label: 'Envío Auto', cta: 'Envío Auto', icon: 'package' },
  { key: 'flete-motocarro', orderType: 'flete', vehicle: 'motocarro', label: 'Flete Moto Carro', cta: 'Flete Moto Carro', icon: 'truck' },
  { key: 'flete-camion', orderType: 'flete', vehicle: 'camion2t', label: 'Flete Camión', cta: 'Flete Camión', icon: 'truck' },
] as const;

const paymentMethods = [
  { value: 'efectivo', label: 'Efectivo', icon: 'money' },
  { value: 'transferencia', label: 'Transferencia', icon: 'credit-card' },
];

const ORDER_TYPE_ICONS = {
  envio: 'package',
  mandadito: 'shopping-cart',
  flete: 'truck',
  viaje: 'car',
} as const;

// ── Multi-stop types ──────────────────────────────────────────────────────────
interface DeliveryStop {
  id: string;            // local React key
  address: string;
  lat: string;
  lng: string;
  receiverContact: string;
  receiverPhone: string;
  description: string;
}

function emptyStop(): DeliveryStop {
  return { id: crypto.randomUUID(), address: '', lat: '', lng: '', receiverContact: '', receiverPhone: '', description: '' };
}

export default function EnviarPaquetePage() {
  const { openDrawer, email, displayName, profilePhoto, avgRating, phone } = useClientContext();
  const router = useRouter();
  const [orderType, setOrderType] = useState<'envio' | 'mandadito' | 'flete' | 'viaje'>('envio');
  const [shoppingList, setShoppingList] = useState('');
  const [maxBudget, setMaxBudget] = useState('');
  const [sending, setSending] = useState(false);
  const [success, setSuccess] = useState(false);
  const [createdOrderId, setCreatedOrderId] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [dateScheduled, setDateScheduled] = useState('');
  const [promoCode, setPromoCode] = useState('');
  const [promoResult, setPromoResult] = useState<{ discount_amount: number; description: string | null; code_id: string } | null>(null);
  const [promoError, setPromoError] = useState<string | null>(null);
  const [promoLoading, setPromoLoading] = useState(false);
  const [promoOpen, setPromoOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [senderOpen, setSenderOpen] = useState(false);
  const [receiverOpen, setReceiverOpen] = useState(false);
  const [destHistory, setDestHistory] = useState<Array<{ address: string; lat: string; lng: string }>>([]);
  useEffect(() => {
    try {
      const raw = localStorage.getItem('tukitask_dest_history');
      if (raw) setDestHistory(JSON.parse(raw));
    } catch {}
  }, []);
  const [step, setStep] = useState<1 | 2 | 3>(1);

  // Address search overlay state — now also handles stop index
  const [searchMode, setSearchMode] = useState<null | 'pickup' | 'delivery' | `stop_${number}`>(null);
  // Location picker (map pin) state
  const [pickerMode, setPickerMode] = useState<null | 'pickup' | 'delivery' | `stop_${number}`>(null);
  const [showServicePicker, setShowServicePicker] = useState(true);
  const [offerSheetOpen, setOfferSheetOpen] = useState(false);
  const [paymentSheetOpen, setPaymentSheetOpen] = useState(false);
  const [serviceSelection, setServiceSelection] = useState(0);
  const [editingServiceNote, setEditingServiceNote] = useState(false);
  const serviceDetailsRef = useRef<HTMLDivElement>(null);
  const serviceNoteRef = useRef<HTMLTextAreaElement>(null);
  const senderRef = useRef<HTMLDivElement>(null);
  const receiverRef = useRef<HTMLDivElement>(null);
  const shoppingListRef = useRef<HTMLTextAreaElement>(null);
  const actionBarRef = useRef<HTMLDivElement>(null);
  const submitErrorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!serviceSelection || showServicePicker) return;
    const frame = requestAnimationFrame(() => {
      const details = serviceDetailsRef.current;
      const actionBar = actionBarRef.current;
      if (!details || !actionBar) return;
      const distance = details.getBoundingClientRect().bottom - actionBar.getBoundingClientRect().top + 16;
      if (distance > 0) {
        window.scrollBy({
          top: distance,
          behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
        });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [serviceSelection, showServicePicker]);

  useEffect(() => {
    if (!editingServiceNote) return;
    const viewport = window.visualViewport;
    let frame = 0;
    const revealNote = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const note = serviceNoteRef.current;
        if (!note || document.activeElement !== note) return;
        const viewportBottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
        const bar = actionBarRef.current?.getBoundingClientRect();
        const visibleBottom = bar && bar.top < viewportBottom && bar.bottom > 0
          ? Math.min(viewportBottom, bar.top)
          : viewportBottom;
        const distance = note.getBoundingClientRect().bottom - visibleBottom + 16;
        if (distance > 0) window.scrollBy({ top: distance, behavior: 'instant' });
      });
    };
    viewport?.addEventListener('resize', revealNote);
    window.addEventListener('resize', revealNote);
    revealNote();
    return () => {
      cancelAnimationFrame(frame);
      viewport?.removeEventListener('resize', revealNote);
      window.removeEventListener('resize', revealNote);
    };
  }, [editingServiceNote]);

  useEffect(() => {
    if (!submitError || showServicePicker) return;
    const frame = requestAnimationFrame(() => {
      submitErrorRef.current?.scrollIntoView({
        block: 'center',
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [submitError, showServicePicker]);

  type SavedPlace = { address: string; lat: string; lng: string };
  const [savedPlaces, setSavedPlaces] = useState<Record<'casa' | 'trabajo', SavedPlace | null>>({ casa: null, trabajo: null });
  useEffect(() => {
    try {
      const raw = localStorage.getItem('tukitask_saved_places');
      if (raw) setSavedPlaces(prev => ({ ...prev, ...JSON.parse(raw) }));
    } catch {}
  }, []);

  // Escape key to dismiss address overlay
  useEffect(() => {
    if (!searchMode) return;
    const handleKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSearchMode(null); };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [searchMode]);

  const [form, setForm] = useState({
    pickupAddress: '',
    vehicleType: 'moto',
    senderContact: '',
    senderPhone: '',
    instructions: '',
    paymentMethod: 'efectivo',
    offer: '',
    pickupLat: '',
    pickupLng: '',
  });

  // Auto-fill sender info from profile
  useEffect(() => {
    if (displayName || phone) {
      setForm(f => ({
        ...f,
        senderContact: f.senderContact || displayName || '',
        senderPhone:   f.senderPhone   || phone       || '',
      }));
    }
  }, [displayName, phone]);

  // ── Multi-stop state ──────────────────────────────────────────────────────
  // stops[0] is always the first (and possibly only) delivery destination
  const [stops, setStops] = useState<DeliveryStop[]>([emptyStop()]);
  const MAX_STOPS = 20;

  const updateStop = (idx: number, field: keyof DeliveryStop, value: string) => {
    setStops(prev => prev.map((s, i) => i === idx ? { ...s, [field]: value } : s));
  };

  const addStop = () => {
    if (stops.length >= MAX_STOPS) return;
    setStops(prev => [...prev, emptyStop()]);
  };

  const removeStop = (idx: number) => {
    if (stops.length <= 1) return;
    setStops(prev => prev.filter((_, i) => i !== idx));
  };

  // Nearest-neighbor route optimization — reorders stops in-place
  const [optimized, setOptimized] = useState(false);
  const optimizeStops = () => {
    const pLat = parseFloat(form.pickupLat);
    const pLng = parseFloat(form.pickupLng);
    if (!isFinite(pLat) || !isFinite(pLng)) return;
    const sorted = nearestNeighborSort(
      { lat: pLat, lng: pLng },
      stops,
      s => s.lat,
      s => s.lng,
    );
    setStops(sorted.map((s, i) => ({ ...s, id: stops[i]?.id ?? crypto.randomUUID() })));
    setOptimized(true);
    setTimeout(() => setOptimized(false), 2500);
  };

  // Whether optimize button should be shown
  const canOptimize = stops.length >= 2 && stops.filter(s => isFinite(parseFloat(s.lat)) && isFinite(parseFloat(s.lng))).length >= 2 && isFinite(parseFloat(form.pickupLat));

  // First stop conveniently maps to legacy delivery fields for backward compat
  const firstStop = stops[0];
  const deliveryLat  = firstStop.lat;
  const deliveryLng  = firstStop.lng;



  // User location for proximity bias + auto-fill pickup address (envio only)
  const userLocation = useRef<{ lat: number; lng: number } | null>(null);
  const [pickupLoading, setPickupLoading] = useState(false);
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    setPickupLoading(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        userLocation.current = { lat, lng };
        // In mandadito mode keep coords for search bias only — don't fill the pickup field
        // (Point A is the store, not the client's location)
        if (orderType === 'mandadito') { setPickupLoading(false); return; }
        update('pickupLat', lat.toFixed(6));
        update('pickupLng', lng.toFixed(6));
        try {
          const res = await fetch('/api/maps/geocode', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reverse: true, lat, lng }),
          });
          const data = await res.json();
          update('pickupAddress', data.result?.display_name || `${lat.toFixed(4)}, ${lng.toFixed(4)}`);
        } catch {
          update('pickupAddress', `${lat.toFixed(4)}, ${lng.toFixed(4)}`);
        }
        setPickupLoading(false);
      },
      () => setPickupLoading(false),
      { enableHighAccuracy: true, timeout: 10000 },
    );
   
  }, [orderType]);

  /** Fetch route via backend proxy (API key stays server-side) */
  function fetchProxyDirections(lat1: number, lng1: number, lat2: number, lng2: number) {
    return fetch('/api/maps/directions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: { lat: lat1, lng: lng1 },
        to: { lat: lat2, lng: lng2 },
      }),
    }).then(r => r.json());
  }



  // Pricing state
  const [pricing, setPricing] = useState<{ [key: string]: { base_price: number | null, price_per_km: number | null, image_url?: string | null } }>({});
  const [pricingSettings, setPricingSettings] = useState<Record<string, number>>({});
  const [loadingPricing, setLoadingPricing] = useState(true);

  // Fetch pricing config from public API
  useEffect(() => {
    fetch('/api/pricing')
      .then(res => res.json())
      .then(data => {
        const map: { [key: string]: { base_price: number | null, price_per_km: number | null, image_url?: string | null } } = {};
        if (data && data.vehicle_pricing) {
          for (const v of data.vehicle_pricing) {
            const key = v.vehicle_type || '';
            map[key] = {
              base_price: v.base_price === null || v.base_price === undefined ? null : Number(v.base_price),
              price_per_km: v.price_per_km === null || v.price_per_km === undefined ? null : Number(v.price_per_km),
              image_url: v.image_url ?? null,
            };
          }
        }
        const settingsMap: Record<string, number> = {};
        if (data && data.pricing_settings) {
          for (const s of data.pricing_settings) {
            settingsMap[s.key] = Number(s.value);
          }
        }
        setPricing(map);
        setPricingSettings(settingsMap);
        setLoadingPricing(false);
      })
      .catch(() => setLoadingPricing(false));
  }, []);

  // Calcular precio sugerido automáticamente
  // Haversine total distance across all segments: pickup→stop1→stop2→...
  const distanceKm = useMemo(() => {
    const pts: Array<{ lat: number; lng: number }> = [];
    const pLat = parseFloat(form.pickupLat);
    const pLng = parseFloat(form.pickupLng);
    if (isFinite(pLat) && isFinite(pLng)) pts.push({ lat: pLat, lng: pLng });
    for (const s of stops) {
      const lat = parseFloat(s.lat);
      const lng = parseFloat(s.lng);
      if (isFinite(lat) && isFinite(lng)) pts.push({ lat, lng });
    }
    if (pts.length < 2) return 0;
    let total = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      total += haversineKm(pts[i].lat, pts[i].lng, pts[i+1].lat, pts[i+1].lng);
    }
    return Math.max(0, total);
  }, [form.pickupLat, form.pickupLng, stops]);

  // Route/state for routed polyline using provider (Mapbox)
  const [routeCoords, setRouteCoords] = useState<Array<{ lat: number; lng: number }>>([]);
  const [routeDistanceMeters, setRouteDistanceMeters] = useState<number | null>(null);
  const [routeDurationSec, setRouteDurationSec] = useState<number | null>(null);

  // ── Nearby drivers (read-only, display only) ──────────────────────────────
  const [driverLookup, setDriverLookup] = useState<{
    key: string;
    status: DriverLookupStatus;
    drivers: Array<{ vehicle_type: string; lat: number; lng: number }>;
  } | null>(null);
  const retryDriverLookupRef = useRef<(() => void) | null>(null);
  const pickupKey = `${form.pickupLat},${form.pickupLng}`;
  const hasPickupCoordinates = Number.isFinite(parseFloat(form.pickupLat)) && Number.isFinite(parseFloat(form.pickupLng));
  const driverLookupStatus: DriverLookupStatus = driverLookup?.key === pickupKey ? driverLookup.status : 'loading';
  const nearbyDrivers = driverLookup?.key === pickupKey ? driverLookup.drivers : NO_NEARBY_DRIVERS;
  const retryDriverLookup = () => {
    if (!retryDriverLookupRef.current) {
      console.error('[nearby-drivers] No se pudo iniciar el reintento');
      setDriverLookup({ key: pickupKey, status: 'error', drivers: [] });
      return;
    }
    retryDriverLookupRef.current();
  };
  useEffect(() => {
    const lat = parseFloat(form.pickupLat);
    const lng = parseFloat(form.pickupLng);
    if (!isFinite(lat) || !isFinite(lng)) return;
    let cancelled = false;
    let loading = false;
    let refreshRequested = false;
    const load = async () => {
      if (document.hidden) return;
      if (loading) { refreshRequested = true; return; }
      loading = true;
      try {
        const res = await authFetch(`/api/nearby-drivers?lat=${lat}&lng=${lng}&radius_km=50&respect_range=1`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (!Array.isArray(json.drivers)) throw new Error('Respuesta inválida');
        if (!cancelled) setDriverLookup({ key: pickupKey, status: 'ready', drivers: json.drivers });
      } catch (error) {
        if (!cancelled) {
          console.error('[nearby-drivers] No se pudo comprobar disponibilidad', error);
          setDriverLookup({ key: pickupKey, status: 'error', drivers: [] });
        }
      } finally {
        loading = false;
        if (refreshRequested && !cancelled) {
          refreshRequested = false;
          void load();
        }
      }
    };
    const retry = () => {
      setDriverLookup({ key: pickupKey, status: 'loading', drivers: [] });
      void load();
    };
    retryDriverLookupRef.current = retry;
    load();
    const channel = supabase.channel('driver-availability-changes')
      .on('broadcast', { event: 'changed' }, () => { void load(); })
      .subscribe();
    const t = setInterval(load, 4000);
    const onVisible = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      if (retryDriverLookupRef.current === retry) retryDriverLookupRef.current = null;
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
      supabase.removeChannel(channel);
    };
  }, [form.pickupLat, form.pickupLng, pickupKey]);

  const nearbyEta = useMemo(() => {
    const lat = parseFloat(form.pickupLat);
    const lng = parseFloat(form.pickupLng);
    const result: Record<string, number | null> = {};
    if (!isFinite(lat) || !isFinite(lng)) return result;
    for (const d of nearbyDrivers) {
      if (!Number.isFinite(d.lat) || !Number.isFinite(d.lng)) continue;
      const km = haversineKm(lat, lng, d.lat, d.lng);
      const speed = d.vehicle_type === 'moto' ? 30 : 25;
      const min = Math.max(1, Math.round((km / speed) * 60));
      if (result[d.vehicle_type] == null || min < (result[d.vehicle_type] as number)) result[d.vehicle_type] = min;
    }
    return result;
  }, [nearbyDrivers, form.pickupLat, form.pickupLng]);
  const selectedAvailability = vehicleAvailability(driverLookupStatus, nearbyEta[form.vehicleType]);

  const visibleNearbyDrivers = useMemo(() => {
    if (showServicePicker) return nearbyDrivers;
    const allowed = orderType === 'flete' ? ['motocarro', 'camion2t'] : ['moto', 'auto'];
    return nearbyDrivers.filter(d => allowed.includes(d.vehicle_type));
  }, [nearbyDrivers, showServicePicker, orderType]);
  const suggestedPrice = useMemo(() => {
    const key = form.vehicleType || '';
    const v = pricing[key];
    const globalMin = pricingSettings['min_shipping_price'] ?? 0;
    const base = v?.base_price ?? null;
    const perKm = v?.price_per_km ?? null;

    // Use real route distance if available, otherwise haversine
    const dist = routeDistanceMeters ? routeDistanceMeters / 1000 : distanceKm;

    let price = 0;
    if (base !== null) price += base;
    if (perKm !== null && dist > 0) price += perKm * dist;

    // If vehicle-specific data is missing, try falling back to globals
    if ((base === null || perKm === null) && pricingSettings) {
      const globalBase = pricingSettings['global_base_price'] ?? pricingSettings['base_price'] ?? 0;
      const globalPerKm = pricingSettings['global_price_per_km'] ?? pricingSettings['price_per_km'] ?? 0;
      if (base === null && globalBase) price = globalBase + (perKm !== null && dist > 0 ? perKm * dist : globalPerKm * dist);
      if (perKm === null && base !== null) price = base + globalPerKm * dist;
    }

    // enforce minimum
    if (globalMin && price < globalMin) price = globalMin;

    // round to nearest integer
    return Math.round(price || 0);
  }, [pricing, pricingSettings, form.vehicleType, distanceKm, routeDistanceMeters]);

  const estimatePriceFor = (vehicle: string) => {
    const vp = pricing[vehicle];
    const dist = routeDistanceMeters ? routeDistanceMeters / 1000 : distanceKm;
    let est = 0;
    if (vp?.base_price) est += vp.base_price;
    if (vp?.price_per_km && dist > 0) est += vp.price_per_km * dist;
    const globalMin = pricingSettings['min_shipping_price'] ?? 0;
    if (globalMin && est < globalMin) est = globalMin;
    return est;
  };

  const ctaLabel = USE_CATEGORY_CAROUSEL
    ? `Pedir ${serviceCategories.find(c => c.orderType === orderType && c.vehicle === form.vehicleType)?.cta ?? ''}`.trim()
    : 'Solicitar';
  const serviceNote = orderType === 'viaje' && form.vehicleType === 'moto'
    ? REMIS_MOTO_NOTE
    : SERVICE_NOTES[orderType];

  const update = (field: string, value: string) => setForm(prev => ({ ...prev, [field]: value }));
  const addServiceSuggestion = (suggestion: string) => {
    setForm(prev => {
      if (prev.instructions.split('\n').includes(suggestion)) return prev;
      const instructions = prev.instructions ? `${prev.instructions}\n${suggestion}` : suggestion;
      return instructions.length <= SERVICE_NOTE_MAX_LENGTH ? { ...prev, instructions } : prev;
    });
  };

  // Editable offer price — initialized from suggestedPrice
  const [offerPrice, setOfferPrice] = useState(0);
  const offerInitialized = useRef(false);
  useEffect(() => {
    if (suggestedPrice > 0 && !offerInitialized.current) {
      setOfferPrice(suggestedPrice);
      offerInitialized.current = true;
    }
  }, [suggestedPrice]);
  // Keep synced when vehicle/route changes AFTER first init
  useEffect(() => {
    if (offerInitialized.current && suggestedPrice > 0) {
      setOfferPrice(suggestedPrice);
    }
  }, [suggestedPrice]);

  const requestIssue = !showServicePicker
    ? serviceRequestIssue({
        orderType,
        pickupAddress: form.pickupAddress,
        hasPickupCoordinates,
        pickupLoading,
        stops,
        availability: selectedAvailability,
        lookupStatus: driverLookupStatus,
        offerPrice,
        senderContact: form.senderContact,
        senderPhone: form.senderPhone,
        shoppingList,
        noteLength: form.instructions.length,
        noteMaxLength: SERVICE_NOTE_MAX_LENGTH,
      })
    : null;

  // ── Dynamic surge pricing ─────────────────────────────────────────────────
  type SurgeData = { suggested: number; range_min: number; range_max: number; multiplier: number; label: string; color: 'green' | 'orange' | 'red' };
  const [surgeData, setSurgeData] = useState<SurgeData | null>(null);
  const surgeCtrlRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const dist = routeDistanceMeters ? routeDistanceMeters / 1000 : distanceKm;
    if (dist <= 0 || !form.vehicleType) { setSurgeData(null); return; }

    // Debounce 600 ms — avoids a request on every coord update while user drags
    const timer = setTimeout(() => {
      surgeCtrlRef.current?.abort();
      const ctrl = new AbortController();
      surgeCtrlRef.current = ctrl;
      fetch(
        `/api/pricing/dynamic?vehicle_type=${encodeURIComponent(form.vehicleType)}&distance_km=${dist.toFixed(3)}`,
        { signal: ctrl.signal },
      )
        .then(r => (r.ok ? r.json() : null))
        .then((data: SurgeData | null) => { if (data && !('error' in data)) setSurgeData(data); })
        .catch(() => {}); // silently ignore AbortError / network errors
    }, 600);

    return () => clearTimeout(timer);
  }, [form.vehicleType, distanceKm, routeDistanceMeters]);

  // Override offerPrice with dynamic suggested when surge data arrives
  useEffect(() => {
    if (surgeData && surgeData.suggested > 0) {
      setOfferPrice(surgeData.suggested);
      offerInitialized.current = true;
    }
  }, [surgeData]);

  // When pickup + first stop coordinates change, request a routed path via backend proxy
  // For multi-stop we compute per-segment then concatenate into one polyline
  useEffect(() => {
    const lat1 = parseFloat(form.pickupLat);
    const lon1 = parseFloat(form.pickupLng);
    const lat2 = parseFloat(deliveryLat);
    const lon2 = parseFloat(deliveryLng);
    if (!isFinite(lat1) || !isFinite(lon1) || !isFinite(lat2) || !isFinite(lon2)) {
      setRouteCoords([]);
      setRouteDistanceMeters(null);
      setRouteDurationSec(null);
      return;
    }

    // Build all waypoint pairs: pickup→stop1, stop1→stop2, ...
    const waypoints: Array<[number, number]> = [[lat1, lon1]];
    for (const s of stops) {
      const la = parseFloat(s.lat), lo = parseFloat(s.lng);
      if (isFinite(la) && isFinite(lo)) waypoints.push([la, lo]);
    }

    // Fetch all segments in parallel
    const pairs: Array<[number, number, number, number]> = [];
    for (let i = 0; i < waypoints.length - 1; i++) {
      pairs.push([waypoints[i][0], waypoints[i][1], waypoints[i+1][0], waypoints[i+1][1]]);
    }

    Promise.all(pairs.map(([a, b, c, d]) => fetchProxyDirections(a, b, c, d)))
      .then(results => {
        let allCoords: Array<{ lat: number; lng: number }> = [];
        let totalDist = 0, totalDur = 0;
        for (const data of results) {
          if (data?.coords?.length > 0) allCoords = allCoords.concat(data.coords);
          if (data?.distance_meters) totalDist += data.distance_meters;
          if (data?.duration_seconds) totalDur += data.duration_seconds;
        }
        setRouteCoords(allCoords);
        setRouteDistanceMeters(totalDist || null);
        setRouteDurationSec(totalDur || null);
      })
      .catch(() => {
        setRouteCoords([]);
        setRouteDistanceMeters(null);
        setRouteDurationSec(null);
      });
   
  }, [form.pickupLat, form.pickupLng, deliveryLat, deliveryLng, stops]);

  const validatePromo = async () => {
    if (!promoCode.trim()) return;
    setPromoLoading(true);
    setPromoError(null);
    setPromoResult(null);
    try {
      const res = await authFetch('/api/promo/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: promoCode.trim(), order_amount: offerPrice || suggestedPrice, order_type: orderType }),
      });
      const data = await res.json();
      if (!res.ok) { setPromoError(data.error || 'Código inválido'); return; }
      setPromoResult({ discount_amount: data.discount_amount, description: data.description, code_id: data.code_id });
    } catch { setPromoError('Error al validar código'); }
    setPromoLoading(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // Validaciones previas al envío
    if (!showServicePicker) setSubmitError(null);
    if (requestIssue) { setSubmitError(requestIssue.message); return; }
    if (!form.pickupAddress.trim()) { setSubmitError('Dirección de recogida requerida'); return; }
    if (!firstStop.address.trim()) { setSubmitError('Dirección de entrega requerida'); return; }
    if (!selectedAvailability.available) { setSubmitError(selectedAvailability.label); return; }
    if (!showServicePicker && form.instructions.length > SERVICE_NOTE_MAX_LENGTH) {
      setSubmitError('El mensaje para el conductor no puede superar los 1000 caracteres'); return;
    }
    if (orderType === 'mandadito' && !shoppingList?.trim()) {
      setSubmitError('Para mandaditos debes escribir qué debe comprar el mensajero'); return;
    }
    const multiStop = stops.length > 1;
    if (multiStop && stops.some(s => !s.address.trim())) {
      setSubmitError('Todas las paradas deben tener dirección'); return;
    }

    // Validação formato teléfono Paraguay (+595 9XX o 09XX, 10 dígitos)
    if (!isValidContactPhone(form.senderPhone)) {
      setSubmitError('Teléfono de remitente inválido. Ej: 0981 123456 o +595981123456'); return;
    }
    for (let i = 0; i < stops.length; i++) {
      const ph = stops[i].receiverPhone;
      if (!isValidContactPhone(ph)) {
        setSubmitError(`Teléfono de destinatario inválido en parada ${i + 1}. Ej: 0981 123456`); return;
      }
    }

    setSending(true);
    try {
      const isMulti = stops.length > 1;
      const res = await authFetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_email: email,
          client_name: displayName || email.split('@')[0],
          client_photo: profilePhoto || '',
          client_avg_rating: avgRating > 0 ? avgRating : null,
          pickup_address: form.pickupAddress,
          // delivery = last stop (single-stop: that one stop; multi-stop: final destination — no A→stops→A duplication)
          delivery_address: stops[stops.length - 1].address,
          receiver_contact: firstStop.receiverContact,
          receiver_phone: firstStop.receiverPhone,
          description: firstStop.description || null,
          order_type: orderType,
          shopping_list: orderType === 'mandadito' ? (shoppingList || null) : null,
          max_budget: orderType === 'mandadito' && maxBudget ? parseInt(maxBudget.replace(/\D/g, '')) || null : null,
          vehicle_type: form.vehicleType,
          sender_contact: form.senderContact,
          sender_phone: form.senderPhone,
          instructions: form.instructions,
          payment_method: form.paymentMethod,
          suggested_price: suggestedPrice,
          offer: offerPrice > 0 ? String(offerPrice) : form.offer,
          pickup_lat: form.pickupLat,
          pickup_lng: form.pickupLng,
          delivery_lat: stops[stops.length - 1].lat,
          delivery_lng: stops[stops.length - 1].lng,
          date_scheduled: dateScheduled ? new Date(dateScheduled).toISOString() : null,
          promo_code: promoResult ? promoCode.trim() : null,
          promo_discount: promoResult?.discount_amount ?? 0,
          // Multi-stop
          stops: isMulti ? stops.map(s => ({
            address: s.address,
            lat: s.lat,
            lng: s.lng,
            receiver_contact: s.receiverContact || null,
            receiver_phone: s.receiverPhone || null,
            description: s.description || null,
          })) : undefined,
        }),
      });
      if (res.status === 401) { router.replace('/auth'); return; }
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Error al crear el pedido');
      }
      const created = await res.json().catch(() => null);
      setCreatedOrderId(created?.id ? String(created.id) : null);
      try {
        const used = stops
          .filter(s => s.address && isFinite(parseFloat(s.lat)) && isFinite(parseFloat(s.lng)))
          .map(s => ({ address: s.address, lat: s.lat, lng: s.lng }));
        const next = [...used, ...destHistory].filter((p, i, arr) => arr.findIndex(q => q.address === p.address) === i).slice(0, 5);
        localStorage.setItem('tukitask_dest_history', JSON.stringify(next));
        setDestHistory(next);
      } catch {}
      setSuccess(true);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Error al crear el pedido');
    } finally {
      setSending(false);
    }
  };

  const handleUseGPS = (field: 'pickup' | 'delivery' | `stop_${number}`) => {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        const latStr = lat.toFixed(6);
        const lngStr = lng.toFixed(6);
        // Reverse geocode to get a human-readable address
        let address = `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
        try {
          const res = await fetch('/api/maps/geocode', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reverse: true, lat, lng }),
          });
          const data = await res.json();
          if (data.result?.display_name) address = data.result.display_name;
        } catch { /* use coordinates as fallback */ }

        if (field === 'pickup') {
          update('pickupAddress', address);
          update('pickupLat', latStr);
          update('pickupLng', lngStr);
        } else if (field === 'delivery') {
          update('deliveryAddress', address);
          update('deliveryLat', latStr);
          update('deliveryLng', lngStr);
        } else if (field.startsWith('stop_')) {
          const idx = parseInt(field.split('_')[1]);
          updateStop(idx, 'lat', latStr);
          updateStop(idx, 'lng', lngStr);
          updateStop(idx, 'address', address);
        }
        setSearchMode(null);
      },
      () => {}
    );
  };

  const openSearch = (mode: 'pickup' | 'delivery' | `stop_${number}`) => setSearchMode(mode);
  const resolveRequestIssue = () => {
    if (!requestIssue) return;
    setSubmitError(null);
    if (requestIssue.kind === 'pickup') openSearch('pickup');
    else if (requestIssue.kind === 'stop') openSearch(`stop_${requestIssue.index}`);
    else if (requestIssue.kind === 'availability') retryDriverLookup();
    else if (requestIssue.kind === 'offer') setOfferSheetOpen(true);
    else if (requestIssue.kind === 'shopping') shoppingListRef.current?.focus();
    else if (requestIssue.kind === 'sender' || requestIssue.kind === 'receiver') {
      if (requestIssue.kind === 'sender') setSenderOpen(true);
      else setReceiverOpen(true);
      const target = requestIssue.kind === 'sender' ? senderRef : receiverRef;
      requestAnimationFrame(() => target.current?.scrollIntoView({
        block: 'start',
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      }));
    }
    else if (requestIssue.kind === 'note') serviceNoteRef.current?.focus();
  };
  const requestIssueAction = requestIssue?.kind === 'pickup' ? 'Elegir origen'
    : requestIssue?.kind === 'stop' ? 'Elegir destino'
    : requestIssue?.kind === 'availability' && requestIssue.retry ? 'Reintentar'
    : requestIssue?.kind === 'offer' ? 'Editar oferta'
    : requestIssue?.kind === 'shopping' ? 'Completar lista'
    : requestIssue?.kind === 'sender' || requestIssue?.kind === 'receiver' ? 'Revisar datos'
    : requestIssue?.kind === 'note' ? 'Editar mensaje'
    : null;

  // Resolve address/coords from search or picker into state
  const resolveLocation = (mode: typeof searchMode, address: string, lat: number, lng: number) => {
    if (!mode) return;
    if (mode === 'pickup') {
      update('pickupAddress', address);
      update('pickupLat', String(lat));
      update('pickupLng', String(lng));
    } else if (mode.startsWith('stop_')) {
      const idx = parseInt((mode as string).split('_')[1]);
      updateStop(idx, 'address', address);
      updateStop(idx, 'lat', String(lat));
      updateStop(idx, 'lng', String(lng));
    }
  };

  const [successCountdown, setSuccessCountdown] = useState(5);
  useEffect(() => {
    if (!success || createdOrderId) return;
    setSuccessCountdown(5);
    const iv = setInterval(() => {
      setSuccessCountdown(prev => {
        if (prev <= 1) { clearInterval(iv); router.push('/cliente'); return 0; }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(iv);
  }, [success, createdOrderId, router]);

  const SERVICE_LABELS: Record<string, { title: string; sub: string; newLabel: string }> = {
    envio:     { title: '¡Envío registrado!',     sub: 'Tu solicitud se ha creado correctamente. Te notificaremos cuando un Tasker acepte tu envío.',     newLabel: 'Nuevo Envío' },
    mandadito: { title: '¡Mandadito registrado!', sub: 'Tu solicitud se ha creado correctamente. Te notificaremos cuando un Tasker acepte tu mandadito.', newLabel: 'Nuevo Mandadito' },
    flete:     { title: '¡Flete registrado!',     sub: 'Tu solicitud se ha creado correctamente. Te notificaremos cuando un Tasker acepte tu flete.',     newLabel: 'Nuevo Flete' },
    viaje:     { title: '¡Remis solicitado!',     sub: 'Tu solicitud se ha creado correctamente. Te notificaremos cuando un conductor acepte tu viaje.',     newLabel: 'Nuevo Remis' },
  };
  const svcLabel = SERVICE_LABELS[orderType] ?? SERVICE_LABELS.envio;

  if (success && createdOrderId) {
    return (
      <SearchingDriver
        orderId={createdOrderId}
        serviceLabel={svcLabel.newLabel.replace('Nuevo ', '')}
      />
    );
  }

  if (success) {
    return (
      <div className="enviar-success-screen">
        <div style={{ marginBottom: '1rem', display: 'flex', justifyContent: 'center' }}>
          <div style={{ width: 64, height: 64, borderRadius: 999, background: 'rgba(34,197,94,0.12)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="check" size={28} color="#22c55e" />
          </div>
        </div>
        <h2 style={{ fontSize: '1.5rem', fontWeight: 800, marginBottom: '0.5rem' }}>{svcLabel.title}</h2>
        <p style={{ color: '#6b7280', marginBottom: '1.25rem', maxWidth: 320 }}>{svcLabel.sub}</p>
        <p style={{ color: '#9ca3af', fontSize: '0.85rem', marginBottom: '1.5rem' }}>
          Redirigiendo al panel en <strong style={{ color: '#22c55e' }}>{successCountdown}s</strong>…
        </p>
        <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
          <Link href="/cliente/mis-envios" className="client-btn client-btn-primary">Ver Mis Envíos</Link>
          <button className="client-btn" style={{ background: '#f1f5f9', color: '#374151' }} onClick={() => { setSuccess(false); setStep(1); setForm(f => ({ pickupAddress: '', pickupLat: '', pickupLng: '', vehicleType: 'moto', senderContact: f.senderContact, senderPhone: f.senderPhone, instructions: '', paymentMethod: 'efectivo', offer: '' })); setStops([emptyStop()]); }}>
            {svcLabel.newLabel}
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      {/* Address search fullscreen overlay */}
      {searchMode && (() => {
        const activeIdx = searchMode.startsWith('stop_') ? parseInt((searchMode as string).split('_')[1]) : -1;
        const hasCoords = (lat: string, lng: string) => isFinite(parseFloat(lat)) && isFinite(parseFloat(lng));
        const targetIdx = activeIdx >= 0 ? activeIdx : 0;
        const applyToStop = (address: string, lat: string, lng: string) => {
          updateStop(targetIdx, 'address', address);
          updateStop(targetIdx, 'lat', lat);
          updateStop(targetIdx, 'lng', lng);
          setSearchMode(null);
        };
        const current = stops[targetIdx];
        const canSaveCurrent = !!current && !!current.address && hasCoords(current.lat, current.lng);
        const stopPlaceholder = (i: number) => orderType === 'viaje' ? 'Destino' : `Destino${stops.length > 1 ? ` ${i + 1}` : ''}`;
        return (
        <div className="enviar-search-overlay">
          <div className="enviar-search-header">
            <button type="button" className="enviar-search-back" onClick={() => setSearchMode(null)} aria-label="Cerrar">
              <svg width="22" height="22" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
            </button>
            <span className="enviar-route-heading">Tu ruta</span>
          </div>

          <div className="enviar-route-card">
            <div className="enviar-route-line" aria-hidden />
            <div className="enviar-route-row">
              <span className="enviar-route-pin origin" />
              <div className="enviar-route-field">
                {searchMode === 'pickup' ? (
                  <MapboxSearch
                    key="pickup"
                    autoFocus
                    fullScreen
                    placeholder={orderType === 'mandadito' ? 'Almacén o tienda' : orderType === 'viaje' ? 'Punto de salida' : 'Punto de recogida'}
                    value={form.pickupAddress}
                    onSelect={(name: string, lat: number, lng: number) => {
                      resolveLocation('pickup', name, lat, lng);
                      setSearchMode(stops[0]?.address ? null : 'stop_0');
                    }}
                  />
                ) : (
                  <button type="button" className="enviar-route-text" onClick={() => setSearchMode('pickup')}>
                    {form.pickupAddress || 'Punto de recogida'}
                  </button>
                )}
              </div>
            </div>

            {stops.map((stop, idx) => (
              <div className="enviar-route-row" key={stop.id}>
                <span className="enviar-route-pin dest">{stops.length > 1 ? idx + 1 : ''}</span>
                <div className="enviar-route-field">
                  {activeIdx === idx ? (
                    <MapboxSearch
                      key={`stop_${idx}`}
                      autoFocus
                      fullScreen
                      placeholder={stopPlaceholder(idx)}
                      value={stop.address}
                      onSelect={(name: string, lat: number, lng: number) => {
                        resolveLocation(`stop_${idx}`, name, lat, lng);
                        setSearchMode(null);
                      }}
                    />
                  ) : (
                    <button type="button" className="enviar-route-text" onClick={() => setSearchMode(`stop_${idx}`)}>
                      {stop.address || stopPlaceholder(idx)}
                    </button>
                  )}
                </div>
                {stops.length > 1 && (
                  <button
                    type="button"
                    className="enviar-route-remove"
                    onClick={() => { removeStop(idx); setSearchMode(null); }}
                    aria-label="Eliminar parada"
                  >
                    <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2.2} strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
                  </button>
                )}
              </div>
            ))}

            {stops.length < MAX_STOPS && (
              <button
                type="button"
                className="enviar-route-add"
                onClick={() => { addStop(); setSearchMode(`stop_${stops.length}`); }}
              >
                <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2.5} strokeLinecap="round"><path d="M12 5v14M5 12h14"/></svg>
                Agregar parada {stops.length > 1 ? `(${stops.length}/${MAX_STOPS})` : '(opcional)'}
              </button>
            )}
          </div>

          <div className="enviar-route-actions">
            {searchMode === 'pickup' && (
              <button type="button" className="enviar-search-gps" onClick={() => handleUseGPS('pickup')}>
                <svg width="20" height="20" fill="none" stroke="currentColor" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3" /><path d="M12 2v4m0 12v4m10-10h-4M6 12H2" strokeWidth={2} strokeLinecap="round" /></svg>
                <span>Usar mi ubicación actual</span>
              </button>
            )}
            <button type="button" className="enviar-search-gps" onClick={() => { setPickerMode(searchMode as typeof pickerMode); setSearchMode(null); }}>
              <svg width="20" height="20" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} strokeLinecap="round"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z"/><circle cx="12" cy="9" r="2.5" fill="currentColor" stroke="none"/></svg>
              <span>Seleccionar en el mapa</span>
            </button>

            {searchMode !== 'pickup' && (
              <>
                {(['casa', 'trabajo'] as const).map(key => {
                  const saved = savedPlaces[key];
                  const label = key === 'casa' ? 'Casa' : 'Trabajo';
                  const save = () => {
                    if (!canSaveCurrent) return;
                    const next = { ...savedPlaces, [key]: { address: current.address, lat: current.lat, lng: current.lng } };
                    setSavedPlaces(next);
                    try { localStorage.setItem('tukitask_saved_places', JSON.stringify(next)); } catch {}
                  };
                  return (
                    <div className="enviar-place-row" key={key}>
                      <button
                        type="button"
                        className="enviar-place-main"
                        disabled={!saved && !canSaveCurrent}
                        onClick={() => { if (saved) applyToStop(saved.address, saved.lat, saved.lng); else save(); }}
                      >
                        <span className="enviar-place-icon">
                          {key === 'casa'
                            ? <svg width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M3 11l9-8 9 8v10a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1V11z"/></svg>
                            : <svg width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 7V5a2 2 0 00-2-2h-4a2 2 0 00-2 2v2"/></svg>}
                        </span>
                        <span className="enviar-place-text">
                          <span className="enviar-place-title">{label}</span>
                          <span className="enviar-place-sub">{saved ? saved.address : canSaveCurrent ? 'Guardar el destino actual' : 'Elegí un destino para guardarlo'}</span>
                        </span>
                      </button>
                      {saved && canSaveCurrent && current.address !== saved.address && (
                        <button type="button" className="enviar-place-save" onClick={save} aria-label={`Guardar destino actual como ${label}`}>Guardar actual</button>
                      )}
                    </div>
                  );
                })}

                {destHistory.length > 0 && <div className="enviar-place-heading">Recientes</div>}
                {destHistory.map(p => (
                  <button key={p.address} type="button" className="enviar-place-row enviar-place-main" onClick={() => applyToStop(p.address, p.lat, p.lng)}>
                    <span className="enviar-place-icon">
                      <svg width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>
                    </span>
                    <span className="enviar-place-text"><span className="enviar-place-title">{p.address}</span></span>
                  </button>
                ))}
              </>
            )}
          </div>
        </div>
        );
      })()}

      {/* Location Picker (Uber/Bolt style) */}
      {pickerMode && (
        <LocationPicker
          mode={pickerMode.startsWith('stop_') ? 'delivery' : pickerMode as 'pickup' | 'delivery'}
          initialCenter={
            pickerMode === 'pickup' && form.pickupLat && form.pickupLng
              ? { lat: Number(form.pickupLat), lng: Number(form.pickupLng) }
              : pickerMode.startsWith('stop_') && stops[parseInt((pickerMode as string).split('_')[1])]?.lat
              ? { lat: Number(stops[parseInt((pickerMode as string).split('_')[1])].lat), lng: Number(stops[parseInt((pickerMode as string).split('_')[1])].lng) }
              : null
          }
          onConfirm={(address, lat, lng) => {
            resolveLocation(pickerMode, address, lat, lng);
            setPickerMode(null);
          }}
          onClose={() => setPickerMode(null)}
        />
      )}

      {/* Clean form page */}
      <div className={`enviar-page enviar-page-bolt ${!showServicePicker ? 'enviar-page-selected' : ''}`}>
        <button type="button" className="enviar-map-back" onClick={() => router.push('/cliente')} aria-label="Volver al inicio">
          <svg width="22" height="22" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M15 19l-7-7 7-7" /></svg>
        </button>

        <div className="enviar-page-body">
          {/* Order type toggle — solo visible en paso 1 */}
          {step === 1 ? (
            <>
          {USE_CATEGORY_CAROUSEL ? (
            (!showServicePicker || stops.some(s => isFinite(parseFloat(s.lat)) && isFinite(parseFloat(s.lng)))) ? (
            <div className="enviar-order-toggle enviar-category-carousel">
              {serviceCategories.map(cat => {
                const selected = !showServicePicker && orderType === cat.orderType && form.vehicleType === cat.vehicle;
                const est = estimatePriceFor(cat.vehicle);
                const eta = nearbyEta[cat.vehicle];
                const availability = vehicleAvailability(driverLookupStatus, eta);
                const hasDest = stops.some(s => isFinite(parseFloat(s.lat)) && isFinite(parseFloat(s.lng)));
                return (
                  <button
                    key={cat.key}
                    type="button"
                    disabled={!availability.available}
                    className={`enviar-category-card ${selected && availability.available ? 'active' : ''}`}
                    onClick={() => {
                      setOrderType(cat.orderType);
                      setShowServicePicker(false);
                      setSubmitError(null);
                      update('vehicleType', cat.vehicle);
                      setServiceSelection(n => n + 1);
                    }}
                  >
                    <span className="enviar-category-icon">
                      {pricing[cat.vehicle]?.image_url
                        ? <img src={pricing[cat.vehicle].image_url!} alt={cat.label} width={56} height={56} />
                        : <Icon name={cat.icon as import('@/components/Icon').IconName} size={26} />}
                    </span>
                    <span className="enviar-category-label">{cat.label}</span>
                    <span className="enviar-category-price">
                      {!hasDest ? 'Elegí destino' : !loadingPricing && est > 0 ? `${Math.round(est).toLocaleString('es-PY')} Gs` : '—'}
                    </span>
                    <span className="enviar-category-eta">{availability.label}</span>
                  </button>
                );
              })}
            </div>
            ) : destHistory.length > 0 ? (
              <div className="enviar-dest-history">
                <div className="enviar-dest-history-title">Destinos recientes</div>
                {destHistory.map(p => (
                  <button
                    key={p.address}
                    type="button"
                    className="enviar-dest-history-item"
                    onClick={() => {
                      updateStop(0, 'address', p.address);
                      updateStop(0, 'lat', p.lat);
                      updateStop(0, 'lng', p.lng);
                    }}
                  >
                    <span aria-hidden>🕘</span>
                    <span className="enviar-dest-history-text">{p.address}</span>
                  </button>
                ))}
              </div>
            ) : null
          ) : showServicePicker ? (
          <>
          <div className="enviar-step-title enviar-service-heading" style={{ padding: '12px 14px', gap: 6, marginBottom: 12 }}>
              <div>
                <div className="enviar-step-title-main">¿Qué servicio necesitás?</div>
                <div className="enviar-step-title-sub">Elegí una opción y completá el recorrido.</div>
              </div>
            </div>
            <div className="enviar-order-toggle">
                {([
                  { key: 'viaje',     icon: 'car'     as const, label: 'Remis',      sub: 'Traslado de personas' },
                  { key: 'envio',     icon: 'package' as const, label: 'Envío',      sub: 'Paquetes y objetos' },
                  { key: 'flete',     icon: 'truck'   as const, label: 'Flete',      sub: 'Carga y mudanzas' },
                ] as const).map(tab => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => {
                    setOrderType(tab.key);
                    setShowServicePicker(false);
                    setSubmitError(null);
                    if (tab.key === 'flete' && !['motocarro', 'camion2t'].includes(form.vehicleType)) update('vehicleType', 'motocarro');
                    if (tab.key === 'viaje') {
                      update('vehicleType', 'auto');
                    }
                    setServiceSelection(n => n + 1);
                  }}
                  className={`enviar-order-tab ${orderType === tab.key ? 'active' : ''}`}
                >
                  <span className="enviar-order-tab-icon">
                    {(() => {
                      const vt = tab.key === 'flete' ? 'camion2t' : tab.key === 'viaje' ? 'auto' : 'moto';
                      const imgUrl = pricing[vt]?.image_url;
                      return imgUrl
                        ? <img src={imgUrl} alt={tab.label} width={40} height={40} />
                        : <Icon name={tab.icon} size={20} />;
                    })()}
                  </span>
                  <span className="enviar-order-tab-text">
                    <span className="enviar-order-tab-label">{tab.label}</span>
                    <span className="enviar-order-tab-sublabel">{tab.sub}</span>
                  </span>
                  {orderType === tab.key && (
                    <span className="enviar-vehicle-check">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
                    </span>
                  )}
                </button>
              ))}
            </div>
            </>
            ) : (
            <div className="enviar-selected-service-row">
              <div className="enviar-selected-service-name">
                {orderType === 'mandadito' ? 'Mandaditos' : orderType === 'flete' ? 'Flete' : orderType === 'viaje' ? 'Remis' : 'Envío'}
              </div>
              <button type="button" className="enviar-change-service" onClick={() => setShowServicePicker(true)}>← Cambiar servicio</button>
            </div>
            )}
            </>
          ) : (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14 }}>
              <span className={`enviar-step-pill ${orderType}`}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Icon name={ORDER_TYPE_ICONS[orderType]} size={12} />
                  {orderType === 'mandadito' ? 'Mandaditos' : orderType === 'flete' ? 'Flete' : orderType === 'viaje' ? 'Remis' : 'Envío'}
                </span>
              </span>
              <span style={{ fontSize: '0.72rem', color: 'var(--client-text-secondary)' }}>Paso {step} de 3</span>
            </div>
          )}

          {step === 1 && showServicePicker && USE_CATEGORY_CAROUSEL && (
            <div className="enviar-availability-notice" role="status">
              {!hasPickupCoordinates ? (
                <>
                  <span>{pickupLoading ? 'Detectando tu ubicación…' : 'Elegí un punto de partida para buscar conductores.'}</span>
                  {!pickupLoading && <button type="button" onClick={() => openSearch('pickup')}>Elegir origen</button>}
                </>
              ) : driverLookupStatus === 'loading' ? (
                <span>Buscando conductores cercanos…</span>
              ) : driverLookupStatus === 'error' ? (
                <>
                  <span>No se pudo comprobar la disponibilidad de conductores.</span>
                  <button type="button" onClick={retryDriverLookup}>Reintentar</button>
                </>
              ) : !serviceCategories.some(cat => vehicleAvailability(driverLookupStatus, nearbyEta[cat.vehicle]).available) ? (
                <>
                  <span>No hay conductores disponibles por ahora.</span>
                  <button type="button" onClick={retryDriverLookup}>Reintentar</button>
                </>
              ) : !stops.some(stop => Number.isFinite(parseFloat(stop.lat)) && Number.isFinite(parseFloat(stop.lng))) ? (
                <>
                  <span>Elegí un destino para ver los servicios disponibles.</span>
                  <button type="button" onClick={() => openSearch('stop_0')}>Elegir destino</button>
                </>
              ) : null}
            </div>
          )}

          {/* Step indicator: Remis uses the continuous Bolt-style layout */}
          {showServicePicker && step > 1 && orderType !== 'viaje' && <div className="enviar-step-indicator">
            {[1, 2, 3].map((s) => (
              <div key={s} className="enviar-step-item">
                <div className={`enviar-step-circle ${step === s ? 'active' : step > s ? 'done' : ''}`}>
                  {step > s ? (
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
                  ) : s}
                </div>
                {s < 3 && <div className={`enviar-step-line ${step > s ? 'done' : ''}`} />}
              </div>
            ))}
          </div>}

          <form id="enviar-form" onSubmit={handleSubmit}>

            {/* ── STEP 1: ADDRESSES / BOLT-STYLE CONTINUOUS REMIS ── */}
            {(step === 1 || !showServicePicker) && (
              <>
                {(
                  <div className="enviar-bolt-map-shell">
                    <RoutePreviewMap
                      pickup={{
                        lat: isFinite(parseFloat(form.pickupLat)) ? parseFloat(form.pickupLat) : -27.451,
                        lng: isFinite(parseFloat(form.pickupLng)) ? parseFloat(form.pickupLng) : -58.986,
                      }}
                      stops={stops
                        .filter(s => isFinite(parseFloat(s.lat)) && isFinite(parseFloat(s.lng)))
                        .map(s => ({ lat: parseFloat(s.lat), lng: parseFloat(s.lng) }))}
                      routeCoords={routeCoords}
                      drivers={visibleNearbyDrivers}
                      routeSummary={routeDistanceMeters || distanceKm > 0 ? `${routeDistanceMeters ? (routeDistanceMeters / 1000).toFixed(1) : distanceKm.toFixed(1)} km · ${routeDurationSec ? Math.max(1, Math.round(routeDurationSec / 60)) : Math.max(1, Math.round((distanceKm / 30) * 60))} min` : undefined}
                    />
                  </div>
                )}
                <div className="enviar-address-section">
                  <div className="enviar-route-summary">
                    {!showServicePicker && (
                      <div className="enviar-trip-route-heading">Tu recorrido · Tocá para editar</div>
                    )}
                    <div className="enviar-route-line" aria-hidden />
                    <div className="enviar-route-row">
                      <span className="enviar-route-pin origin" />
                      <button type="button" className="enviar-route-summary-text" aria-label={!showServicePicker ? `Origen: ${form.pickupAddress || 'elegir origen'}` : undefined} onClick={() => { if (!pickupLoading) openSearch('pickup'); }}>
                        {pickupLoading ? 'Detectando ubicación…' : form.pickupAddress || 'Tu ubicación'}
                      </button>
                    </div>
                    {stops.map((stop, idx) => (
                      <div className="enviar-route-row" key={stop.id}>
                        <span className="enviar-route-pin dest">{stops.length > 1 ? idx + 1 : ''}</span>
                        <button type="button" className={`enviar-route-summary-text${stop.address ? '' : ' placeholder'}`} aria-label={!showServicePicker ? `Destino${stops.length > 1 ? ` ${idx + 1}` : ''}: ${stop.address || 'elegir destino'}` : undefined} onClick={() => openSearch(`stop_${idx}`)}>
                          {stop.address || (stops.length > 1 ? `Elegir destino ${idx + 1}` : 'Elegir destino')}
                        </button>
                      </div>
                    ))}
                  </div>

                  {/* Optimize route button — visible when ≥2 stops have coords */}
                  {canOptimize && (
                    <button
                      type="button"
                      onClick={optimizeStops}
                      className="enviar-optimize-btn"
                      title="Reordena las paradas de más cercana a más lejana para reducir la distancia total"
                    >
                      {optimized ? (
                        <>
                          <svg width="15" height="15" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
                          Ruta optimizada
                        </>
                      ) : (
                        <>
                          <svg width="15" height="15" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M3 6h18M6 12h12M9 18h6"/></svg>
                          Optimizar ruta
                        </>
                      )}
                    </button>
                  )}
                </div>

                {/* Route info pill */}
                {orderType !== 'viaje' && (routeDistanceMeters || distanceKm > 0) && (
                  <div className="enviar-route-info">
                    <div className="enviar-route-stat">
                      <span className="enviar-route-icon" style={{ background: '#F5C518', color: '#1C1C2E' }}>
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z"/><circle cx="12" cy="9" r="2.5" fill="currentColor" stroke="none"/></svg>
                      </span>
                      <span><strong>{routeDistanceMeters ? (routeDistanceMeters/1000).toFixed(1) : distanceKm.toFixed(1)}</strong> km</span>
                    </div>
                    {stops.length > 1 && (
                      <>
                        <div className="enviar-route-divider" />
                        <div className="enviar-route-stat">
                          <span className="enviar-route-icon" style={{ background: '#F5C518', color: '#1C1C2E' }}>
                            <Icon name="map-pin" size={10} />
                          </span>
                          <span><strong>{stops.length}</strong> paradas</span>
                        </div>
                      </>
                    )}
                    <div className="enviar-route-divider" />
                    <div className="enviar-route-stat">
                      <span className="enviar-route-icon" style={{ background: '#F5C518', color: '#1C1C2E' }}>
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                      </span>
                      <span><strong>{routeDurationSec ? Math.max(1, Math.round(routeDurationSec/60)) : Math.max(1, Math.round((distanceKm / 30) * 60))}</strong> min</span>
                    </div>
                    {suggestedPrice > 0 && (
                      <>
                        <div className="enviar-route-divider" />
                        <div className="enviar-route-stat">
                          <span className="enviar-route-icon" style={{ background: '#F5C518' }}>
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#1C1C2E" strokeWidth="2.5" strokeLinecap="round"><path d="M12 2v20M17 5H9.5a3.5 3.5 0 000 7h5a3.5 3.5 0 010 7H6"/></svg>
                          </span>
                          <span>Desde <strong>{suggestedPrice.toLocaleString('es-PY')} Gs</strong></span>
                        </div>
                      </>
                    )}
                  </div>
                )}

                {/* Mandadito extra fields */}
                {orderType === 'mandadito' && (
                  <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div>
                      <label className="enviar-mandadito-label">
                        Lista de lo que necesitás <span className="enviar-mandadito-note">(describí cada producto)</span>
                      </label>
                      <textarea
                        ref={shoppingListRef}
                        className="enviar-field-textarea"
                        placeholder={'Ej:\n- 1 kg arroz Ceres\n- 2 lt leche La Láctea\n- 6 huevos'}
                        value={shoppingList}
                        onChange={e => setShoppingList(e.target.value)}
                        rows={4}
                      />
                    </div>
                    <div>
                      <label className="enviar-mandadito-label">
                        Monto máximo a gastar <span className="enviar-mandadito-note">(Gs.)</span>
                      </label>
                      <input
                        type="text"
                        inputMode="numeric"
                        className="enviar-field-input"
                        placeholder="Ej: 50.000"
                        value={maxBudget}
                        onChange={e => {
                          const raw = e.target.value.replace(/\D/g, '');
                          setMaxBudget(raw ? parseInt(raw).toLocaleString('es-PY') : '');
                        }}
                      />
                    </div>
                  </div>
                )}

                {showServicePicker && orderType !== 'viaje' && <button
                  type="button"
                  className="enviar-next-btn"
                  disabled={!form.pickupLat || !firstStop.lat || (orderType === 'mandadito' && !shoppingList.trim())}
                  onClick={() => setStep(2)}
                >
                  Continuar
                  <svg width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5" strokeLinecap="round"><path d="M5 12h14M12 5l7 7-7 7"/></svg>
                </button>}
              </>
            )}

            {/* ── STEP 2: VEHICLE + PRICE + PAYMENT ── */}
            {(step === 2 || !showServicePicker) && (
              <>
                {!USE_CATEGORY_CAROUSEL && (
                <div className="enviar-step-title" style={{ padding: '12px 14px', gap: 6, marginBottom: 12 }}>
                  <div>
                    <div className="enviar-step-title-main">Elegí el vehículo y tu precio</div>
                    <div className="enviar-step-title-sub">El conductor puede aceptar o proponerte otro monto.</div>
                  </div>
                </div>
                )}
                {/* Vehicle cards */}
                {!USE_CATEGORY_CAROUSEL && (
                <div className="enviar-vehicle-grid">
                  {vehicleTypes.filter(v =>
                    orderType === 'flete' ? ['motocarro', 'camion2t'].includes(v.value) :
                    ['moto', 'auto'].includes(v.value)
                  ).map(v => {
                    const vp = pricing[v.value];
                    const availability = vehicleAvailability(driverLookupStatus, nearbyEta[v.value]);
                    const dist = routeDistanceMeters ? routeDistanceMeters / 1000 : distanceKm;
                    let estPrice = 0;
                    if (vp?.base_price) estPrice += vp.base_price;
                    if (vp?.price_per_km && dist > 0) estPrice += vp.price_per_km * dist;
                    const globalMin = pricingSettings['min_shipping_price'] ?? 0;
                    if (globalMin && estPrice < globalMin) estPrice = globalMin;
                    return (
                      <button
                        key={v.value}
                        type="button"
                        disabled={!availability.available}
                        className={`enviar-vehicle-card ${form.vehicleType === v.value && availability.available ? 'selected' : ''}`}
                        onClick={() => update('vehicleType', v.value)}
                      >
                        <span className="enviar-vehicle-icon">
                          {pricing[v.value]?.image_url ? (
                            <img
                              src={pricing[v.value].image_url!}
                              alt={v.label}
                              width={72}
                              height={72}
                            />
                          ) : (
                            <Icon name={v.icon as import('@/components/Icon').IconName} size={32} />
                          )}
                        </span>
                        <div className="enviar-vehicle-info">
                          <span className="enviar-vehicle-name">{v.label}</span>
                          <span className="enviar-vehicle-sub">
                            {orderType === 'viaje' && v.value === 'moto' ? 'Capacidad 1 Persona' :
                             orderType === 'viaje' && v.value === 'auto' ? 'Capacidad hasta 3 personas' :
                             v.sub}
                            {` · ${availability.label}`}
                          </span>
                        </div>
                        <div className="enviar-vehicle-price">
                          {!loadingPricing && estPrice > 0 ? (
                            <span>{Math.round(estPrice).toLocaleString('es-PY')} <small>Gs</small></span>
                          ) : (
                            <span className="enviar-vehicle-hint">{v.priceHint}</span>
                          )}
                        </div>
                        {form.vehicleType === v.value && availability.available && (
                          <span className="enviar-vehicle-check">
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
                )}

                {/* Price control */}
                <div className="enviar-price-section">
                  {/* Surge badge — only visible when multiplier > 1 */}
                  {surgeData && surgeData.multiplier > 1.0 && (
                    <div className={`enviar-surge-badge enviar-surge-${surgeData.color}`}>
                      {surgeData.color === 'red' ? '🔥' : '⚡'} {surgeData.label}
                    </div>
                  )}
                  <div className="enviar-price-label">
                    Tu oferta al Tasker
                    {(surgeData?.suggested ?? suggestedPrice) > 0 && (
                      <button
                        type="button"
                        className="enviar-price-reset"
                        onClick={() => setOfferPrice(surgeData?.suggested ?? suggestedPrice)}
                      >
                        Sugerido: {(surgeData?.suggested ?? suggestedPrice).toLocaleString('es-PY')} Gs
                      </button>
                    )}
                  </div>
                  {surgeData && surgeData.multiplier > 1.0 && (
                    <div className="enviar-surge-range">
                      Rango normal: {surgeData.range_min.toLocaleString('es-PY')} – {surgeData.range_max.toLocaleString('es-PY')} Gs
                    </div>
                  )}
                  <div className="enviar-price-control">
                    <button
                      type="button"
                      className="enviar-price-btn minus"
                      onClick={() => setOfferPrice(prev => Math.max(0, prev - 5000))}
                      disabled={offerPrice <= 0}
                      aria-label="Restar 5.000"
                    >
                      <svg width="20" height="20" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5" strokeLinecap="round"><path d="M5 12h14" /></svg>
                    </button>
                    <div className="enviar-price-display">
                      <input
                        type="text"
                        inputMode="numeric"
                        className="enviar-price-input"
                        value={offerPrice > 0 ? offerPrice.toLocaleString('es-PY') : '0'}
                        onChange={(e) => {
                          const raw = e.target.value.replace(/\D/g, '');
                          setOfferPrice(Math.max(0, parseInt(raw) || 0));
                        }}
                      />
                      <span className="enviar-price-currency">Gs</span>
                    </div>
                    <button
                      type="button"
                      className="enviar-price-btn plus"
                      onClick={() => setOfferPrice(prev => prev + 5000)}
                      aria-label="Sumar 5.000"
                    >
                      <svg width="20" height="20" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
                    </button>
                  </div>
                </div>

                {/* Low-price warning */}
                {(surgeData?.suggested ?? suggestedPrice) > 0 &&
                  offerPrice < (surgeData?.suggested ?? suggestedPrice) && (
                  <div className="enviar-price-warning">
                    <div className="enviar-price-warning-icon">⚠️</div>
                    <div className="enviar-price-warning-body">
                      <p className="enviar-price-warning-title">Tu Oferta es baja.</p>
                      <p className="enviar-price-warning-text">
                        Sube un poco tu oferta para aumentar las posibilidades de aceptación inmediata.
                      </p>
                    </div>
                  </div>
                )}

                {/* Payment method */}
                <div className="enviar-payment-pills">
                  {paymentMethods.map(pm => (
                    <button
                      key={pm.value}
                      type="button"
                      className={`enviar-pay-pill ${form.paymentMethod === pm.value ? 'active' : ''}`}
                      onClick={() => update('paymentMethod', pm.value)}
                    >
                      <span className="enviar-pay-pill-icon">
                        <Icon name={pm.icon as import('@/components/Icon').IconName} size={14} />
                      </span>
                      <span>{pm.label}</span>
                    </button>
                  ))}
                </div>

                {showServicePicker && orderType !== 'viaje' && <div className="enviar-step-actions">
                  <button type="button" className="enviar-back-btn" onClick={() => setStep(1)}>
                    <svg width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5" strokeLinecap="round"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>
                  </button>
                  <button
                    type="button"
                    className="enviar-next-btn"
                    disabled={offerPrice <= 0}
                    onClick={() => setStep(3)}
                    style={{ flex: 1 }}
                  >
                    Continuar
                    <svg width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5" strokeLinecap="round"><path d="M5 12h14M12 5l7 7-7 7"/></svg>
                  </button>
                </div>}
              </>
            )}

            {/* ── STEP 3: CONTACTS ── */}
            {(step === 3 || !showServicePicker) && (
              <>
                {(orderType !== 'viaje' || !isValidContactPhone(form.senderPhone)) && (
                <>
                <div className="enviar-step-title" style={{ padding: '6px 10px', gap: 6 }}>
                  <div>
                    <div className="enviar-step-title-main" style={{ fontSize: 13 }}>                    {'Confirmá tus datos de contacto'}</div>
                                        <div className="enviar-step-title-sub" style={{ fontSize: 11 }}>{'El conductor los usará para coordinar el servicio.'}</div>
                  </div>
                </div>

                <div ref={senderRef} className={`enviar-accordion${senderOpen ? ' open' : ''}${form.senderContact && form.senderPhone ? ' has-value' : ''}`} style={{ marginTop: '0.75rem' }}>
                  <button type="button" className="enviar-accordion-row" onClick={() => setSenderOpen(o => !o)} aria-expanded={senderOpen}>
                    <span className="enviar-accordion-left">
                      <span className="enviar-accordion-icon">👤</span>
                      <span className="enviar-accordion-label">{orderType === 'viaje' ? 'Tus datos de contacto' : 'Remitente'}{form.senderContact ? ` · ${form.senderContact}` : ''}</span>
                    </span>
                    <svg className="enviar-accordion-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M6 9l6 6 6-6" /></svg>
                  </button>
                  <div className="enviar-accordion-body">
                    <div className="enviar-accordion-content">
                      <div className="enviar-field-row" style={{ paddingTop: 12 }}>
                        <div className="enviar-field">
                          <label className="enviar-field-label">Nombre</label>
                          <input
                            className="enviar-field-input"
                            placeholder="Nombre completo"
                            value={form.senderContact}
                            onChange={e => update('senderContact', e.target.value)}
                            onInvalid={() => setSenderOpen(true)}
                            required={orderType !== 'viaje'}
                            autoComplete="name"
                          />
                        </div>
                        <div className="enviar-field">
                          <label className="enviar-field-label">Teléfono</label>
                          <input
                            className="enviar-field-input"
                            type="tel"
                            placeholder="0981 000 000"
                            value={form.senderPhone}
                            onChange={e => update('senderPhone', e.target.value)}
                            onInvalid={() => setSenderOpen(true)}
                            required={orderType !== 'viaje'}
                            autoComplete="tel"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
                </>
                )}

                {(orderType !== 'viaje' || stops.some(stop => !isValidContactPhone(stop.receiverPhone))) && (
                <div ref={receiverRef} className={`enviar-accordion${receiverOpen ? ' open' : ''}${stops.some(s => s.receiverContact || s.receiverPhone) ? ' has-value' : ''}`} style={{ marginTop: '0.75rem' }}>
                  <button type="button" className="enviar-accordion-row" onClick={() => setReceiverOpen(o => !o)} aria-expanded={receiverOpen}>
                    <span className="enviar-accordion-left">
                      <span className="enviar-accordion-icon">📦</span>
                      <span className="enviar-accordion-label">Datos de quien recibe</span>
                      <span style={{ fontWeight: 400, color: 'var(--client-text-secondary)', fontSize: '0.75rem' }}>(opcional)</span>
                    </span>
                    <svg className="enviar-accordion-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M6 9l6 6 6-6" /></svg>
                  </button>
                  <div className="enviar-accordion-body">
                    <div className="enviar-accordion-content">
                {stops.map((stop, idx) => (
                  <div key={stop.id} style={{ paddingTop: 12 }}>
                    {stops.length > 1 && (
                      <div className="enviar-contact-header">Recibe en destino {idx + 1}</div>
                    )}
                    <div className="enviar-field-row">
                      <div className="enviar-field">
                        <label className="enviar-field-label">Nombre</label>
                        <input
                          className="enviar-field-input"
                          placeholder="Nombre de quien recibe"
                          value={stop.receiverContact}
                          onChange={e => updateStop(idx, 'receiverContact', e.target.value)}
                          autoComplete="off"
                        />
                      </div>
                      <div className="enviar-field">
                        <label className="enviar-field-label">Teléfono</label>
                        <input
                          className="enviar-field-input"
                          type="tel"
                          placeholder="0981 000 000"
                          value={stop.receiverPhone}
                          onChange={e => updateStop(idx, 'receiverPhone', e.target.value)}
                          autoComplete="off"
                        />
                      </div>
                    </div>
                  </div>
                ))}
                    </div>
                  </div>
                </div>
                )}

                <div ref={serviceDetailsRef} className="enviar-contact-card" style={{ marginTop: '0.75rem' }}>
                    <div className="enviar-trip-note">
                      <div className="enviar-trip-note-heading">
                        <label htmlFor="service-note">Mensaje para el {orderType === 'mandadito' ? 'mensajero' : 'conductor'}</label>
                        <span>Opcional</span>
                      </div>
                      <p id="service-note-help" className="enviar-trip-note-help">Se envía junto con tu solicitud; no es un chat.</p>
                      <textarea
                        ref={serviceNoteRef}
                        id="service-note"
                        className="enviar-field-textarea"
                        placeholder={serviceNote.placeholder}
                        value={form.instructions}
                        onChange={e => update('instructions', e.target.value)}
                        onFocus={() => setEditingServiceNote(true)}
                        onBlur={() => setEditingServiceNote(false)}
                        maxLength={SERVICE_NOTE_MAX_LENGTH}
                        aria-invalid={form.instructions.length > SERVICE_NOTE_MAX_LENGTH}
                        aria-describedby="service-note-help service-note-count"
                        rows={2}
                      />
                      <div id="service-note-count" className="enviar-trip-note-count">
                        {form.instructions.length > SERVICE_NOTE_MAX_LENGTH
                          ? `Eliminá ${form.instructions.length - SERVICE_NOTE_MAX_LENGTH} caracteres para continuar`
                          : `${SERVICE_NOTE_MAX_LENGTH - form.instructions.length} caracteres disponibles`}
                      </div>
                      <div className="enviar-trip-note-suggestions" role="group" aria-label="Agregar una sugerencia al mensaje">
                        {serviceNote.suggestions.map(suggestion => {
                          const added = form.instructions.split('\n').includes(suggestion);
                          const fits = form.instructions.length + (form.instructions ? 1 : 0) + suggestion.length <= SERVICE_NOTE_MAX_LENGTH;
                          return (
                            <button
                              key={suggestion}
                              type="button"
                              disabled={added || !fits}
                              title={added ? 'Ya agregado' : !fits ? 'No hay espacio suficiente en el mensaje' : undefined}
                              onClick={() => addServiceSuggestion(suggestion)}
                            >
                              {added ? '✓ ' : '+ '}{suggestion}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                </div>

                {/* Extras: Programar + Promo — accordion colapsable */}
                <div style={{ marginTop: '0.75rem', display: 'flex', flexDirection: 'column', gap: 8 }}>

                  {/* ── Programar pedido accordion ── */}
                  <div className={`enviar-accordion${scheduleOpen ? ' open' : ''}${dateScheduled ? ' has-value' : ''}`}>
                    <button
                      type="button"
                      className="enviar-accordion-row"
                      onClick={() => setScheduleOpen(o => !o)}
                      aria-expanded={scheduleOpen}
                    >
                      <span className="enviar-accordion-left">
                        <span className="enviar-accordion-icon">📅</span>
                        <span className="enviar-accordion-label">
                          {dateScheduled
                            ? (() => {
                                const d = new Date(dateScheduled);
                                return d.toLocaleString('es-PY', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
                              })()
                            : 'Reservas'}
                        </span>
                        {dateScheduled && <span className="enviar-accordion-badge scheduled">Programado</span>}
                      </span>
                      <svg
                        className="enviar-accordion-chevron"
                        width="16" height="16" viewBox="0 0 24 24" fill="none"
                        stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"
                      >
                        <path d="M6 9l6 6 6-6" />
                      </svg>
                    </button>
                    <div className="enviar-accordion-body">
                      <div className="enviar-accordion-content">
                        <label className="enviar-field-label" style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                          Elegí fecha y hora
                        </label>
                        <input
                          type="datetime-local"
                          className="enviar-field-input"
                          value={dateScheduled}
                          onChange={e => setDateScheduled(e.target.value)}
                          min={new Date(Date.now() + 5 * 60000).toISOString().slice(0, 16)}
                        />
                        {dateScheduled && (
                          <button
                            type="button"
                            onClick={() => { setDateScheduled(''); setScheduleOpen(false); }}
                            style={{ marginTop: 8, background: 'none', border: 'none', color: 'var(--client-danger)', fontSize: '0.8rem', fontWeight: 600, cursor: 'pointer', padding: 0 }}
                          >
                            × Cancelar programación
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* ── Código promocional accordion ── */}
                  <div className={`enviar-accordion${promoOpen ? ' open' : ''}${promoResult ? ' has-value' : ''}`}>
                    <button
                      type="button"
                      className="enviar-accordion-row"
                      onClick={() => setPromoOpen(o => !o)}
                      aria-expanded={promoOpen}
                    >
                      <span className="enviar-accordion-left">
                        <span className="enviar-accordion-icon">🏷️</span>
                        <span className="enviar-accordion-label">
                          {promoResult
                            ? `${promoCode.toUpperCase()} · -${promoResult.discount_amount.toLocaleString('es-PY')} Gs`
                            : '¿Tenés un código promo?'}
                        </span>
                        {promoResult && <span className="enviar-accordion-badge promo">✓ Aplicado</span>}
                      </span>
                      <svg
                        className="enviar-accordion-chevron"
                        width="16" height="16" viewBox="0 0 24 24" fill="none"
                        stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"
                      >
                        <path d="M6 9l6 6 6-6" />
                      </svg>
                    </button>
                    <div className="enviar-accordion-body">
                      <div className="enviar-accordion-content">
                        <div style={{ display: 'flex', gap: 8 }}>
                          <input
                            className="enviar-field-input"
                            placeholder="Ej: PROMO10"
                            value={promoCode}
                            onChange={e => { setPromoCode(e.target.value.toUpperCase()); setPromoResult(null); setPromoError(null); }}
                            style={{ flex: 1 }}
                            autoCapitalize="characters"
                            autoComplete="off"
                          />
                          <button
                            type="button"
                            onClick={validatePromo}
                            disabled={promoLoading || !promoCode.trim()}
                            className="enviar-promo-apply-btn"
                          >
                            {promoLoading ? '...' : 'Aplicar'}
                          </button>
                        </div>
                        {promoResult && (
                          <div className="enviar-accordion-feedback success">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M20 6L9 17l-5-5"/></svg>
                            Descuento: -{promoResult.discount_amount.toLocaleString('es-PY')} Gs{promoResult.description ? ` · ${promoResult.description}` : ''}
                          </div>
                        )}
                        {promoError && (
                          <div className="enviar-accordion-feedback error">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>
                            {promoError}
                          </div>
                        )}
                        {promoResult && (
                          <button
                            type="button"
                            onClick={() => { setPromoResult(null); setPromoCode(''); setPromoError(null); }}
                            style={{ marginTop: 8, background: 'none', border: 'none', color: 'var(--client-danger)', fontSize: '0.8rem', fontWeight: 600, cursor: 'pointer', padding: 0 }}
                          >
                            × Quitar código
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                </div>

                {/* CTA */}
                {submitError && (
                  <div ref={submitErrorRef} role={!showServicePicker ? 'alert' : undefined} style={{ padding: '10px 14px', borderRadius: 10, background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.25)', color: 'var(--client-danger)', fontSize: '0.84rem', fontWeight: 500, marginTop: '0.5rem', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Icon name="exclamation" size={12} color="var(--client-danger)" />
                    {submitError}
                  </div>
                )}
                <div ref={actionBarRef} className="enviar-step-actions">
                  {requestIssue && (
                    <div id="service-request-guidance" className="enviar-trip-guidance" role="status">
                      <span>{requestIssue.message}</span>
                      {requestIssueAction && (
                        <button type="button" onClick={resolveRequestIssue} disabled={requestIssue.kind === 'pickup' && pickupLoading}>
                          {requestIssueAction}
                        </button>
                      )}
                    </div>
                  )}
                  {!showServicePicker && (
                    <div className="enviar-bolt-inline-actions">
                      <button type="button" className="enviar-bolt-option-btn" onClick={() => setOfferSheetOpen(true)}>
                        <span>Tu oferta</span><strong>{offerPrice.toLocaleString('es-PY')} Gs</strong>
                      </button>
                      <button type="button" className="enviar-bolt-option-btn" onClick={() => setPaymentSheetOpen(true)}>
                        <span>Pago</span><strong>{paymentMethods.find(pm => pm.value === form.paymentMethod)?.label}</strong>
                      </button>
                    </div>
                  )}
                  {showServicePicker && orderType !== 'viaje' && <button type="button" className="enviar-back-btn" onClick={() => setStep(2)}>
                    <svg width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5" strokeLinecap="round"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>
                  </button>}
                  <button
                    type="submit"
                    form="enviar-form"
                    className="enviar-submit-final"
                    disabled={sending || offerPrice <= 0 || !selectedAvailability.available || Boolean(requestIssue)}
                    aria-describedby={requestIssue ? 'service-request-guidance' : undefined}
                    style={{ flex: 1 }}
                  >
                    {sending ? (
                      <span className="enviar-cta-loading">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" className="animate-spin">
                          <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" strokeDasharray="31.4 31.4" strokeLinecap="round" />
                        </svg>
                        Enviando...
                      </span>
                    ) : !selectedAvailability.available ? (
                      <>{selectedAvailability.label}</>
                    ) : promoResult ? (
                      <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        {ctaLabel} ·
                        <span style={{ textDecoration: 'line-through', opacity: 0.6, fontSize: '0.85em' }}>{offerPrice.toLocaleString('es-PY')} Gs</span>
                        <span style={{ color: '#bbf7d0', fontWeight: 800 }}>{Math.max(0, offerPrice - promoResult.discount_amount).toLocaleString('es-PY')} Gs</span>
                      </span>
                    ) : (
                      <>{ctaLabel} · {offerPrice > 0 ? offerPrice.toLocaleString('es-PY') : '0'} Gs</>
                    )}
                  </button>
                </div>

                {showServicePicker && orderType !== 'viaje' && <div style={{ height: '1rem' }} />}
              </>
            )}

            {!showServicePicker && offerSheetOpen && (
              <div className="enviar-sheet-backdrop" role="presentation" onMouseDown={() => setOfferSheetOpen(false)}>
                <div className="enviar-sheet" role="dialog" aria-modal="true" aria-label="Tu oferta al conductor" onMouseDown={e => e.stopPropagation()}>
                  <div className="enviar-sheet-grip" />
                  <div className="enviar-sheet-title">Tu oferta al conductor</div>
                  <p className="enviar-trip-offer-help">Tu oferta es una propuesta: el conductor puede aceptarla o proponer otro monto.</p>
                  <div className="enviar-price-control">
                    <button type="button" className="enviar-price-btn minus" aria-label="Restar 5.000 guaraníes" onClick={() => setOfferPrice(p => Math.max(0, p - 5000))}>−</button>
                    <div className="enviar-price-display">
                      <input className="enviar-price-input" aria-label="Monto de la oferta en guaraníes" inputMode="numeric" value={offerPrice > 0 ? offerPrice.toLocaleString('es-PY') : '0'} onChange={e => setOfferPrice(Math.max(0, parseInt(e.target.value.replace(/\D/g, '')) || 0))} />
                      <span className="enviar-price-currency">Gs</span>
                    </div>
                    <button type="button" className="enviar-price-btn plus" aria-label="Sumar 5.000 guaraníes" onClick={() => setOfferPrice(p => p + 5000)}>+</button>
                  </div>
                  <button type="button" className="enviar-sheet-confirm" onClick={() => setOfferSheetOpen(false)}>Confirmar oferta</button>
                </div>
              </div>
            )}

            {!showServicePicker && paymentSheetOpen && (
              <div className="enviar-sheet-backdrop" role="presentation" onMouseDown={() => setPaymentSheetOpen(false)}>
                <div className="enviar-sheet" role="dialog" aria-modal="true" aria-label="Forma de pago" onMouseDown={e => e.stopPropagation()}>
                  <div className="enviar-sheet-grip" />
                  <div className="enviar-sheet-title">Forma de pago</div>
                  <div className="enviar-payment-pills enviar-sheet-payment">
                    {paymentMethods.map(pm => (
                      <button key={pm.value} type="button" className={`enviar-pay-pill ${form.paymentMethod === pm.value ? 'active' : ''}`} onClick={() => update('paymentMethod', pm.value)}>
                        <span className="enviar-pay-pill-icon"><Icon name={pm.icon as import('@/components/Icon').IconName} size={14} /></span>
                        <span>{pm.label}</span>
                      </button>
                    ))}
                  </div>
                  <button type="button" className="enviar-sheet-confirm" onClick={() => setPaymentSheetOpen(false)}>Confirmar pago</button>
                </div>
              </div>
            )}

          </form>
        </div>
      </div>
    </>
  );
}
