'use client';
import { useState, useRef, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import ServiceChatInput from '../components/ServiceChatInput';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useClientContext } from '../context';
import { authFetch } from '@/lib/authFetch';

const MapboxSearch = dynamic(() => import('../components/MapboxSearch'), { ssr: false });
const LocationPicker = dynamic(() => import('../components/LocationPicker'), { ssr: false });

// Category type from API
interface ServiceCategory {
  service_type: string;
  label: string;
  emoji: string;
  gender: string;
  suggested_price: number | null;
  sort_order: number;
}

// Adapt API data to the { key, label, icon } shape used in the UI
function toUICategory(c: ServiceCategory) {
  return { key: c.service_type, label: c.label, icon: c.emoji };
}

function filterByGender(cats: ServiceCategory[], gender: string) {
  if (gender === 'mujer')  return cats.filter(c => c.gender === 'mujer' || c.gender === 'ambos');
  if (gender === 'hombre') return cats.filter(c => c.gender === 'hombre' || c.gender === 'ambos');
  return cats; // indiferente: all
}

const paymentMethods = [
  { value: 'efectivo', label: 'Efectivo', icon: '💵' },
  { value: 'transferencia', label: 'Transferencia', icon: '🏦' },
];

// Service pricing: loaded dynamically from /api/service-categories

export default function SolicitarServicioPage() {
  const { openDrawer, email, displayName, profilePhoto, avgRating } = useClientContext();
  const [sending, setSending] = useState(false);
  const [success, setSuccess] = useState(false);
  const [submitError, setSubmitError] = useState('');

  // Promo code state
  const [promoCode, setPromoCode] = useState('');
  const [promoResult, setPromoResult] = useState<{ discount_amount: number; description: string | null; code_id: string } | null>(null);
  const [promoError, setPromoError] = useState<string | null>(null);
  const [promoLoading, setPromoLoading] = useState(false);
  const [promoOpen, setPromoOpen] = useState(false);

  // Dynamic categories from DB
  const [allCategories, setAllCategories] = useState<ServiceCategory[]>([]);
  const [servicePrices, setServicePrices] = useState<Record<string, number | null>>({});
  const [categoriesStatus, setCategoriesStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  useEffect(() => {
    fetch('/api/service-categories')
      .then(r => {
        if (!r.ok) throw new Error('No se pudieron cargar las categorías');
        return r.json();
      })
      .then((cats: ServiceCategory[]) => {
        if (!Array.isArray(cats)) throw new Error('Respuesta de categorías inválida');
        setAllCategories(cats);
        const prices: Record<string, number | null> = {};
        cats.forEach(c => { prices[c.service_type] = c.suggested_price; });
        setServicePrices(prices);
        setCategoriesStatus('ready');
      })
      .catch(error => {
        console.error('[servicio] Error al cargar categorías:', error);
        setCategoriesStatus('error');
      });
  }, []);

  // Helper to get categories filtered by current gender preference
  const getCategoriesForGender = (g: string) => filterByGender(allCategories, g).map(toUICategory);

  // Location state (same pattern as enviar)
  const [locationAddress, setLocationAddress] = useState('');
  const [locationLat, setLocationLat] = useState('');
  const [locationLng, setLocationLng] = useState('');
  const [searchMode, setSearchMode] = useState(false);
  const [pickerMode, setPickerMode] = useState(false);
  const [locationLoading, setLocationLoading] = useState(false);

  // Escape key to dismiss address overlay
  useEffect(() => {
    if (!searchMode) return;
    const handleKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSearchMode(false); };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [searchMode]);

  // Auto-detect client location on mount
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    setLocationLoading(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        setLocationLat(lat.toFixed(6));
        setLocationLng(lng.toFixed(6));
        try {
          const res = await fetch('/api/maps/geocode', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reverse: true, lat, lng }),
          });
          const data = await res.json();
          setLocationAddress(data.result?.display_name || `${lat.toFixed(4)}, ${lng.toFixed(4)}`);
        } catch {
          setLocationAddress(`${lat.toFixed(4)}, ${lng.toFixed(4)}`);
        }
        setLocationLoading(false);
      },
      () => setLocationLoading(false),
      { enableHighAccuracy: true, timeout: 8000 },
    );
  }, []);

  // Form fields
  const [category, setCategory] = useState<string | null>(null);
  const [details, setDetails] = useState('');
  const [genderPreference, setGenderPreference] = useState('indiferente'); // 'mujer', 'hombre', 'indiferente'
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [photos, setPhotos] = useState<string[]>([]);
  const [photosUploading, setPhotosUploading] = useState(false);
  const [photoError, setPhotoError] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('efectivo');

  // When / verified state
  const [serviceMode, setServiceMode]     = useState<'ahora' | 'agendar' | null>(null);
  const [scheduledAt, setScheduledAt]     = useState('');  // ISO datetime string
  const [requireVerified, setRequireVerified] = useState(false);

  // Step wizard state
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const categoryDialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    if (step === 2 && categoryDialogRef.current && !categoryDialogRef.current.open) {
      categoryDialogRef.current.showModal();
    }
  }, [step]);

  // Scroll form to top whenever step changes
  const formBodyRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (formBodyRef.current) {
      formBodyRef.current.scrollTop = 0;
    }
  }, [step]);

  const handlePhoto = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setPhotosUploading(true);
    setPhotoError('');
    const uploaded: string[] = [];
    for (let i = 0; i < fileList.length; i++) {
      const file = fileList[i];
      try {
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve((reader.result as string).split(',')[1]);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        const res = await authFetch('/api/upload-service-photo', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ base64, mimeType: file.type }),
        });
        const json = await res.json();
        if (!res.ok || !json.url) throw new Error(json.error || 'No se pudo subir la foto');
        uploaded.push(json.url);
      } catch (error) {
        console.error('[servicio] Error al subir foto:', error);
        setPhotoError('No se pudieron subir todas las fotos. Revisá los archivos e intentá nuevamente.');
      }
    }
    setPhotos(prev => [...prev, ...uploaded]);
    setPhotosUploading(false);
  };

  const validatePromo = async () => {
    if (!promoCode.trim()) return;
    setPromoLoading(true);
    setPromoError(null);
    setPromoResult(null);
    try {
      const res = await authFetch('/api/promo/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: promoCode.trim(), order_amount: 0, order_type: 'tecnico' }),
      });
      const data = await res.json();
      if (!res.ok) { setPromoError(data.error || 'Código inválido'); return; }
      setPromoResult({ discount_amount: data.discount_amount, description: data.description, code_id: data.code_id });
    } catch { setPromoError('Error al validar código'); }
    setPromoLoading(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!category) return;
    setSending(true);
    setSubmitError('');
    try {
      // Upload audio if present
      let audioUrl: string | undefined;
      if (audioBlob) {
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve((reader.result as string).split(',')[1]);
          reader.onerror = reject;
          reader.readAsDataURL(audioBlob);
        });
        const ext = audioBlob.type.includes('mp4') ? 'mp4' : audioBlob.type.includes('ogg') ? 'ogg' : 'webm';
        const safeName = `${Date.now()}_${(email || 'anon').replace(/[^a-z0-9]/gi, '_')}.${ext}`;
        const upRes = await authFetch('/api/upload-audio', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ base64, mimeType: audioBlob.type, fileName: safeName }),
        });
        const upJson = await upRes.json();
        if (upRes.ok && upJson.url) audioUrl = upJson.url;
      }

      const res = await authFetch('/api/tecnico/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action:                   'create',
          service_type:             category,
          service_gender:           genderPreference,
          client_name:              displayName || email.split('@')[0] || null,
          client_photo:             profilePhoto || null,
          client_rating:            avgRating > 0 ? avgRating : null,
          address:                  locationAddress || null,
          lat:                      locationLat   ? Number(locationLat)  : null,
          lng:                      locationLng   ? Number(locationLng)  : null,
          description:              details       || null,
          price:                    null,
          payment_method:           paymentMethod,
          scheduled_at:             serviceMode === 'agendar' && scheduledAt ? scheduledAt : null,
          require_verified_tecnico: requireVerified,
          photos:                   photos.length > 0 ? photos : undefined,
          audio_url:                audioUrl || undefined,
          promo_code:               promoResult ? promoCode.trim() : undefined,
          promo_discount:           promoResult ? promoResult.discount_amount : undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || 'Error al enviar');
      setSuccess(true);
    } catch (err) {
      setSubmitError((err as Error).message || 'Error al enviar la solicitud');
    } finally {
      setSending(false);
    }
  };

  const handleUseGPS = () => {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos.coords.latitude.toFixed(6);
        const lng = pos.coords.longitude.toFixed(6);
        setLocationAddress(`${lat}, ${lng}`);
        setLocationLat(lat);
        setLocationLng(lng);
        setSearchMode(false);
      },
      () => {},
    );
  };

  const router = useRouter();

  useEffect(() => {
    if (!success) return;
    router.replace('/cliente');
  }, [success, router]);

  if (success) {
    return (
      <div className="enviar-success-screen">
        <div style={{ fontSize: '4rem', marginBottom: '1rem' }}>✅</div>
        <h2 style={{ fontSize: '1.5rem', fontWeight: 800, marginBottom: '0.5rem' }}>¡Solicitud enviada!</h2>
        <p style={{ color: 'var(--client-text-secondary)', marginBottom: '1rem', maxWidth: 320 }}>Se registró tu solicitud. Te notificaremos cuando un Tasker acepte.</p>
        <p style={{ color: 'var(--client-text-secondary)', fontSize: '0.85rem', marginBottom: '2rem' }}>Redirigiendo a Mis Servicios…</p>
        <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
          <Link href="/cliente/mis-servicios" className="client-btn client-btn-primary">Ver mis servicios →</Link>
        </div>
      </div>
    );
  }

  return (
    <>
      {/* Address search fullscreen overlay */}
      {searchMode && (
        <div className="enviar-search-overlay">
          <div className="enviar-search-header">
            <button type="button" className="enviar-search-back" onClick={() => setSearchMode(false)}>
              <svg width="22" height="22" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
            </button>
            <span className="enviar-dot green" style={{ marginLeft: 8 }} />
            <span style={{ fontSize: '0.95rem', fontWeight: 600, color: 'var(--client-text)', marginLeft: 8 }}>
              Ubicación del servicio
            </span>
          </div>
          <div style={{ padding: '12px 16px 0' }}>
            <MapboxSearch
              placeholder="Buscar ubicación..."
              value={locationAddress}
              onSelect={(name: string, lat: number, lng: number) => {
                setLocationAddress(name);
                setLocationLat(String(lat));
                setLocationLng(String(lng));
                setSearchMode(false);
              }}
            />
          </div>
          <button type="button" className="enviar-search-gps" onClick={handleUseGPS}>
            <svg width="20" height="20" fill="none" stroke="currentColor" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3" /><path d="M12 2v4m0 12v4m10-10h-4M6 12H2" strokeWidth={2} strokeLinecap="round" /></svg>
            <span>Usar mi ubicación actual</span>
          </button>
          <button type="button" className="enviar-search-gps" onClick={() => { setSearchMode(false); setPickerMode(true); }}>
            <svg width="20" height="20" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} strokeLinecap="round"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z"/><circle cx="12" cy="9" r="2.5" fill="currentColor" stroke="none"/></svg>
            <span>Seleccionar en el mapa</span>
          </button>
        </div>
      )}

      {/* Location Picker (Uber/Bolt style) */}
      {pickerMode && (
        <LocationPicker
          mode="pickup"
          initialCenter={
            locationLat && locationLng
              ? { lat: Number(locationLat), lng: Number(locationLng) }
              : null
          }
          onConfirm={(address, lat, lng) => {
            setLocationAddress(address);
            setLocationLat(String(lat));
            setLocationLng(String(lng));
            setPickerMode(false);
          }}
          onClose={() => setPickerMode(false)}
        />
      )}

      {/* Clean form page */}
      <div className="enviar-page servicio-page">
        <div className="enviar-page-header">
          <button type="button" className="enviar-page-menu" onClick={openDrawer} aria-label="Menú">
            <svg width="20" height="20" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <h1 className="enviar-page-title">Solicitar Servicio</h1>
        </div>

        <div ref={formBodyRef} className="enviar-page-body">
          {/* Step indicator */}
          <div className="enviar-step-indicator">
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
          </div>

          <form id="servicio-form" onSubmit={handleSubmit}>

            {/* ── STEP 1: UBICACIÓN ── */}
            {step === 1 && (
              <>
                <div className="enviar-step-title">
                  <span className="enviar-step-title-icon">📍</span>
                  <div>
                    <div className="enviar-step-title-main">¿Dónde necesitás el servicio?</div>
                    <div className="enviar-step-title-sub">Ingresá la dirección o usá tu ubicación</div>
                  </div>
                </div>

                <div className="enviar-address-section">
                  <div className="enviar-address-row">
                    <span className="enviar-dot green" />
                    <input
                      className="enviar-address-input"
                      placeholder={locationLoading ? 'Detectando ubicación…' : 'Dirección del servicio'}
                      value={locationAddress}
                      onClick={() => { if (!locationLoading) setSearchMode(true); }}
                      onChange={e => setLocationAddress(e.target.value)}
                      readOnly
                    />
                    <button type="button" className="enviar-gps-btn" onClick={(e) => { e.stopPropagation(); setPickerMode(true); }} aria-label="Seleccionar en mapa">
                      <svg width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} strokeLinecap="round"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z"/><circle cx="12" cy="9" r="2.5" fill="currentColor" stroke="none"/></svg>
                    </button>
                  </div>
                </div>

                {/* ── Cuándo lo necesitás (obligatorio) ── */}
                <div className="servicio-mode-section">
                  <p className="servicio-mode-title">
                    ¿Cuándo lo necesitás? <span style={{ color: 'var(--alert-error-text)' }}>*</span>
                  </p>
                  <div className="servicio-mode-row">
                    <button
                      type="button"
                      onClick={() => setServiceMode('ahora')}
                      className={`servicio-mode-btn ${serviceMode === 'ahora' ? 'active' : ''}`}
                    >
                      ⚡ Ahora
                    </button>
                    <button
                      type="button"
                      onClick={() => setServiceMode('agendar')}
                      className={`servicio-mode-btn ${serviceMode === 'agendar' ? 'active' : ''}`}
                    >
                      📅 Agendar
                    </button>
                  </div>
                  {serviceMode === 'agendar' && (
                    <div style={{ marginTop: '12px', animation: 'fadeIn 0.3s' }}>
                      <input
                        type="datetime-local"
                        value={scheduledAt}
                        min={new Date(Date.now() + 30 * 60 * 1000).toISOString().slice(0, 16)}
                        onChange={e => setScheduledAt(e.target.value)}
                        className="servicio-mode-input"
                      />
                    </div>
                  )}
                  {serviceMode === null && (
                    <p className="servicio-mode-warning">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/></svg>
                      Seleccioná una opción para continuar
                    </p>
                  )}
                </div>

                <div style={{ marginTop: '16px' }}>
                  <button
                    type="button"
                    className="enviar-next-btn"
                    disabled={!locationLat || serviceMode === null || (serviceMode === 'agendar' && !scheduledAt)}
                    onClick={() => setStep(2)}
                  >
                    Continuar
                    <svg width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5" strokeLinecap="round"><path d="M5 12h14M12 5l7 7-7 7"/></svg>
                  </button>
                </div>
              </>
            )}

            {/* ── STEP 2: TIPO DE SERVICIO ── */}
            {step === 2 && (
              <dialog
                ref={categoryDialogRef}
                className="servicio-category-dialog"
                aria-labelledby="servicio-category-title"
                onCancel={e => { e.preventDefault(); setStep(1); }}
              >
                <div className="servicio-category-header">
                  <span className="servicio-category-step">Paso 2 de 3</span>
                  <h2 id="servicio-category-title">¿Qué servicio necesitás?</h2>
                  <p>Elegí tu preferencia y una categoría</p>
                </div>

                <div className="servicio-category-preference">
                  <div className="servicio-category-label" id="servicio-preference-label">Preferencia de profesional</div>
                  <div className="servicio-gender-grid" role="group" aria-labelledby="servicio-preference-label">
                  {[
                    { key: 'mujer',       label: 'Mujer',           avatar: '👩' },
                    { key: 'hombre',      label: 'Hombre',          avatar: '👨' },
                    { key: 'indiferente', label: 'Sin preferencia',  avatar: '🧑' },
                  ].map(pref => (
                    <button
                      key={pref.key}
                      type="button"
                      className={`servicio-gender-card ${genderPreference === pref.key ? 'selected' : ''}`}
                      aria-pressed={genderPreference === pref.key}
                      onClick={() => {
                        setGenderPreference(pref.key);
                        if (category) {
                          const newCats = getCategoriesForGender(pref.key);
                          if (!newCats.find(c => c.key === category)) setCategory(null);
                        }
                      }}
                    >
                      <span className="servicio-gender-emoji">{pref.avatar}</span>
                      <span className="servicio-gender-name">{pref.label}</span>
                      {genderPreference === pref.key && (
                        <span className="enviar-vehicle-check" style={{ top: 6, right: 6 }}>
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
                        </span>
                      )}
                    </button>
                  ))}
                  </div>
                </div>

                <div className="servicio-category-list-heading">
                  <span className="servicio-category-label" id="servicio-category-list-label">Categoría de servicio</span>
                  <span>Deslizá para ver más</span>
                </div>
                <div className="servicio-category-scroll" role="group" aria-labelledby="servicio-category-list-label" tabIndex={0}>
                  {categoriesStatus === 'loading' && <p className="servicio-category-message" role="status">Cargando categorías...</p>}
                  {categoriesStatus === 'error' && <p className="servicio-category-message" role="alert">No se pudieron cargar las categorías. Volvé a intentarlo más tarde.</p>}
                  {categoriesStatus === 'ready' && getCategoriesForGender(genderPreference).length === 0 && (
                    <p className="servicio-category-message">No hay categorías disponibles para esta preferencia.</p>
                  )}
                  <div className="enviar-vehicle-grid servicio-category-grid">
                  {getCategoriesForGender(genderPreference).map(cat => (
                    <button
                      key={cat.key}
                      type="button"
                      className={`enviar-vehicle-card ${category === cat.key ? 'selected' : ''}`}
                      aria-pressed={category === cat.key}
                      onClick={() => setCategory(cat.key)}
                    >
                      <span className="enviar-vehicle-icon">{cat.icon}</span>
                      <div className="enviar-vehicle-info">
                        <span className="enviar-vehicle-name">{cat.label}</span>
                        {servicePrices[cat.key] != null && (servicePrices[cat.key] as number) > 0 && (
                          <span className="enviar-vehicle-sub">Desde {(servicePrices[cat.key] as number).toLocaleString('es-PY')} Gs</span>
                        )}
                      </div>
                      {category === cat.key && (
                        <span className="enviar-vehicle-check">
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
                        </span>
                      )}
                    </button>
                  ))}
                  </div>
                </div>

                <div className="enviar-step-actions servicio-category-actions">
                  <button type="button" className="enviar-back-btn" onClick={() => setStep(1)}>
                    <svg width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5" strokeLinecap="round"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>
                    <span>Atrás</span>
                  </button>
                  <button
                    type="button"
                    className="enviar-next-btn"
                    disabled={!category}
                    onClick={() => setStep(3)}
                    style={{ flex: 1 }}
                  >
                    Continuar
                    <svg width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5" strokeLinecap="round"><path d="M5 12h14M12 5l7 7-7 7"/></svg>
                  </button>
                </div>
              </dialog>
            )}

            {/* ── STEP 3: DETALLES + PRECIO + SUBMIT ── */}
            {step === 3 && (
              <>
                <div className="enviar-step-title">
                  <div>
                    <div className="enviar-step-title-main">Descripción del problema</div>
                    <div className="enviar-step-title-sub">Contános qué necesitás, el Tasker te cotizará</div>
                  </div>
                </div>

                {/* Summary row */}
                <div className="servicio-summary-row">
                  <div className="servicio-summary-col">
                    <span className="servicio-summary-icon">📍</span>
                    <span className="servicio-summary-text">{locationAddress.split(',')[0]}</span>
                  </div>
                  <div className="servicio-summary-divider" />
                  <div className="servicio-summary-col">
                    <span className="servicio-summary-icon">
                      {getCategoriesForGender(genderPreference).find(c => c.key === category)?.icon}
                    </span>
                    <span className="servicio-summary-text">
                      {getCategoriesForGender(genderPreference).find(c => c.key === category)?.label}
                    </span>
                  </div>
                </div>

                {/* Description — obligatorio */}
                <div className="enviar-contact-card" style={{ marginBottom: '0.75rem', border: (!details.trim() && !audioBlob) ? '1.5px solid rgba(239,68,68,0.35)' : undefined }}>
                  <div className="enviar-contact-header" style={{ marginBottom: '0.5rem' }}>
                    Describí el problema <span style={{ color: 'var(--alert-error-text)', fontWeight: 700 }}>*</span>
                  </div>
                  <ServiceChatInput
                    placeholder="Ej: reparar aire acondicionado, limpiar casa 3 habitaciones..."
                    value={details}
                    onChange={setDetails}
                    onSend={(val) => {
                      if (typeof val === 'string') {
                        setDetails(val);
                        setAudioBlob(null);
                      } else {
                        setAudioBlob(val);
                        setDetails('');
                      }
                    }}
                    audioUrl={audioBlob ? URL.createObjectURL(audioBlob) : null}
                    onAudioDelete={() => setAudioBlob(null)}
                    disabled={sending}
                    isSimpleInput={true}
                  />
                </div>

                {/* Photos */}
                <div className="enviar-contact-card" style={{ marginBottom: '0.75rem', background: 'var(--client-action-active)' }}>
                  <div className="enviar-contact-header" style={{ marginBottom: '0.5rem' }}>
                    Fotos del problema <span style={{ fontWeight: 400, textTransform: 'none', color: 'var(--client-text-secondary)', fontSize: '0.72rem' }}>(opcional)</span>
                  </div>
                  <div className="photo-upload-area" style={{ marginBottom: 0 }}>
                    <input
                      id="photo-upload"
                      type="file"
                      accept="image/*"
                      multiple
                      onChange={e => handlePhoto(e.target.files)}
                      className="photo-upload-hidden"
                    />
                    {photos.length === 0 ? (
                      <label htmlFor="photo-upload" className="photo-upload-placeholder" style={{ padding: '12px 0' }}>
                        {photosUploading ? (
                          <span style={{ color: 'var(--panel-accent)', fontSize: '0.85rem', fontWeight: 600 }}>Subiendo...</span>
                        ) : (
                          <>
                            <svg width="28" height="28" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" style={{ color: 'var(--client-text-secondary)' }}>
                              <rect x="3" y="3" width="18" height="18" rx="3" />
                              <circle cx="8.5" cy="8.5" r="1.5" fill="currentColor" stroke="none" />
                              <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
                            </svg>
                            <span className="photo-upload-text">Agregar fotos</span>
                          </>
                        )}
                      </label>
                    ) : (
                      <div className="photo-grid">
                        {photos.map((p, i) => (
                          <div key={i} className="photo-thumb">
                            <img src={p} alt="" />
                            <button
                              type="button"
                              className="photo-thumb-delete"
                              onClick={() => setPhotos(prev => prev.filter((_, idx) => idx !== i))}
                            >
                              <svg width="14" height="14" fill="none" stroke="#fff" viewBox="0 0 24 24" strokeWidth={2.5} strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
                            </button>
                          </div>
                  ))}
                  {!photosUploading && (
                              <label htmlFor="photo-upload" className="photo-add-btn">
                                <svg width="28" height="28" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} strokeLinecap="round" style={{ color: 'var(--client-text-secondary)' }}><path d="M12 5v14M5 12h14" /></svg>
                              </label>
                      )}
                      {!photosUploading && (
                        <label htmlFor="photo-upload" className="photo-add-btn">
                          <svg width="28" height="28" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} strokeLinecap="round" style={{ color: 'var(--client-text-secondary)' }}><path d="M12 5v14M5 12h14" /></svg>
                        </label>
                      )}
                      {photosUploading && (
                        <div className="photo-add-btn" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                          <span style={{ color: 'var(--panel-accent)', fontSize: '0.75rem', fontWeight: 600 }}>...</span>
                        </div>
                      )}
                    </div>
                    )}
                  </div>
                </div>

                {photoError && <div role="alert" style={{ color: 'var(--alert-error-text)', fontSize: '0.8rem', marginBottom: 8 }}>{photoError}</div>}

                {/* Payment method */}
                <div className="enviar-payment-pills">
                  {paymentMethods.map(pm => (
                    <button
                      key={pm.value}
                      type="button"
                      className={`enviar-pay-pill ${paymentMethod === pm.value ? 'active' : ''}`}
                      onClick={() => setPaymentMethod(pm.value)}
                    >
                      <span className="enviar-pay-pill-icon">{pm.icon}</span>
                      <span>{pm.label}</span>
                    </button>
                  ))}
                </div>

                {/* Promo code accordion */}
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
                    </div>
                  </div>
                </div>

                {submitError && (
                  <div style={{ margin: '4px 0 8px', padding: '8px 12px', borderRadius: 10, background: 'var(--alert-error-bg)', color: 'var(--alert-error-text)', fontSize: '0.82rem', fontWeight: 600 }}>
                    ⚠️ {submitError}
                  </div>
                )}

                {!details.trim() && !audioBlob && (
                  <div style={{ margin: '0 0 8px', padding: '9px 12px', borderRadius: 10, background: 'var(--alert-error-bg)', border: '1px solid var(--alert-error-border)', color: 'var(--alert-error-text)', fontSize: '0.8rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 7 }}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}><path d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/></svg>
                    Describí el problema para poder enviar la solicitud
                  </div>
                )}

                <div className="enviar-step-actions">
                  <button type="button" className="enviar-back-btn" onClick={() => setStep(2)}>
                    <svg width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5" strokeLinecap="round"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>
                  </button>
                  <button
                    type="submit"
                    form="servicio-form"
                    className="enviar-submit-final"
                    disabled={sending || photosUploading || !category || (!details.trim() && !audioBlob)}
                    style={{ flex: 1 }}
                  >
                    {sending ? (
                      <span className="enviar-cta-loading">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" className="animate-spin">
                          <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" strokeDasharray="31.4 31.4" strokeLinecap="round" />
                        </svg>
                        Enviando...
                      </span>
                    ) : (
                      <>Solicitar servicio</>
                    )}
                  </button>
                </div>

                <div style={{ height: '1rem' }} />
              </>
            )}

          </form>
        </div>
      </div>
    </>
  );
}
