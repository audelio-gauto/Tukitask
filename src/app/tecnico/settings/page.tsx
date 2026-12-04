'use client';
import React, { useState, useEffect, useRef } from 'react';
import { useTheme } from '@/lib/useTheme';
import { useWorkerContext } from '../../driver/context';
import { authFetch } from '@/lib/authFetch';
import { useRouter, useSearchParams } from 'next/navigation';
import { setAppMode, saveRealRole } from '@/lib/modeSwitch';
import DriverScreenLayout from '../../driver/components/DriverScreenLayout';
import { Icon } from '@/components/Icon';
import AccountSections from '@/components/AccountSections';
import { uploadDocumentFile } from '@/lib/uploadDocument';
import {
  docStatusLabel,
  isExpired,
  TECNICO_DOCS as POLICY_TECNICO_DOCS,
  type DocDerivedStatus,
} from '@/lib/documentPolicy';
import type { IconName } from '@/components/Icon';

type TecnicoDocEntry = { key: string; label: string; icon: IconName; hint?: string; requiresExpiry: boolean };

const TECNICO_DOC_META: Record<string, { icon: IconName; hint?: string }> = {
  selfie_cedula: { icon: 'camera', hint: 'Cara y cedula visibles' },
  cedula_frente: { icon: 'document' },
  antecedentes:  { icon: 'clipboard', hint: 'Vigente' },
  domicilio:     { icon: 'home', hint: 'ANDE, agua o internet' },
};

const TECNICO_DOC_TYPES: TecnicoDocEntry[] = POLICY_TECNICO_DOCS.map(def => ({
  key: def.key,
  label: def.label,
  requiresExpiry: def.requiresExpiry,
  icon: TECNICO_DOC_META[def.key]?.icon ?? 'document',
  hint: TECNICO_DOC_META[def.key]?.hint,
}));

export default function TecnicoSettings() {
  const { email, displayName, profilePhoto: ctxPhoto, setProfilePhoto: setCtxPhoto } = useWorkerContext();
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const docsRef = useRef<HTMLDivElement>(null);
  const searchParams = useSearchParams();
  const [docsOpen, setDocsOpen] = useState(false);
  const [accountSection, setAccountSection] = useState<string | null>(null);

  // Auto-scroll to docs section when ?scroll=docs is in the URL
  useEffect(() => {
    if (searchParams.get('scroll') === 'docs' && docsRef.current) {
      setDocsOpen(true);
      setAccountSection('cuenta-documentos');
      const timer = setTimeout(() => docsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300);
      return () => clearTimeout(timer);
    }
  }, [searchParams]);

  // basic flags
  const [gender, setGender] = useState<'hombre' | 'mujer' | ''>('');
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [localMode, setLocalMode] = useState(false);

  // extended fields (mirror driver settings)
  const { theme: themeMode, setTheme: setThemeMode } = useTheme();
  const [transportMode, setTransportMode] = useState('moto');
  const [vehicleType, setVehicleType] = useState('');
  const [licensePlate, setLicensePlate] = useState('');
  const [navApp, setNavApp] = useState('google_maps');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [company, setCompany] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [phone, setPhone] = useState('');
  const [pickupRange, setPickupRange] = useState('');
  const [acceptsPackages, setAcceptsPackages] = useState(false);
  const [profilePhoto, setProfilePhoto] = useState(ctxPhoto || '');
  const [uploading, setUploading] = useState(false);
  const [docStatus, setDocStatus] = useState<Record<string, { status: string; rejection_reason?: string; expires_at?: string }>>({});
  const [docUploading, setDocUploading] = useState<Record<string, boolean>>({});
  const [docExpiries, setDocExpiries] = useState<Record<string, string>>({});

  useEffect(() => {
    (async () => {
      try {
        if (!email) return;
        const res = await authFetch(`/api/tecnico/settings?email=${encodeURIComponent(email)}`);
        const json = await res.json();
        if (json?.settings) {
          const s = json.settings;
          setGender(s.gender || '');
          // try populate extended fields if present
          setThemeMode((s.theme_mode === 'dark' ? 'dark' : 'light'));
          setTransportMode(s.transport_mode || 'moto');
          setVehicleType(s.vehicle_type || '');
          setLicensePlate(s.license_plate || '');
          setNavApp(s.nav_app || 'google_maps');
          setFirstName(s.first_name || '');
          setLastName(s.last_name || '');
          setCompany(s.company || '');
          setAddress(s.address || '');
          setCity(s.city || '');
          setPhone(s.phone || '');
          setPickupRange(s.pickup_range ?? '');
          setAcceptsPackages(Boolean(s.accepts_packages));
          setProfilePhoto(s.profile_photo || ctxPhoto || '');
          return;
        }
        // If API returns no settings, fallthrough to localStorage
      } catch (e) {
        // API failed (likely table not created) -> enable local mode
        setLocalMode(true);
      }

      // Try load from localStorage as fallback for preview
      try {
        const raw = localStorage.getItem('tecnico_settings_preview');
        if (raw) {
          const obj = JSON.parse(raw);
          if (obj.gender) setGender(obj.gender as 'hombre' | 'mujer');
          if (obj.themeMode) setThemeMode(obj.themeMode === 'dark' ? 'dark' : 'light');
          if (obj.transportMode) setTransportMode(obj.transportMode);
          if (obj.vehicleType) setVehicleType(obj.vehicleType);
          if (obj.licensePlate) setLicensePlate(obj.licensePlate);
          if (obj.navApp) setNavApp(obj.navApp);
          if (obj.firstName) setFirstName(obj.firstName);
          if (obj.lastName) setLastName(obj.lastName);
          if (obj.company) setCompany(obj.company);
          if (obj.address) setAddress(obj.address);
          if (obj.city) setCity(obj.city);
          if (obj.phone) setPhone(obj.phone);
          if (obj.pickupRange) setPickupRange(obj.pickupRange);
          if (obj.acceptsPackages !== undefined) setAcceptsPackages(obj.acceptsPackages);
          if (obj.profilePhoto) setProfilePhoto(obj.profilePhoto);
          setLocalMode(true);
        }
      } catch (e) {
        // ignore
      }
    })();
  }, [email]);

  // Cargar estado de documentos cuando hay email disponible
  useEffect(() => {
    if (!email) return;
    authFetch(`/api/upload-driver-doc?email=${encodeURIComponent(email)}`)
      .then(r => r.json())
      .then(j => {
        const sm: Record<string, { status: string; rejection_reason?: string; expires_at?: string }> = {};
        const ex: Record<string, string> = {};
        for (const d of (j.docs || [])) {
          sm[d.doc_type] = { status: d.status, rejection_reason: d.rejection_reason, expires_at: d.expires_at };
          if (d.expires_at) ex[d.doc_type] = d.expires_at.slice(0, 10);
        }
        setDocStatus(sm);
        setDocExpiries(ex);
      })
      .catch(() => {});
  }, [email]);

  const expiryTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  useEffect(() => () => {
    for (const timer of Object.values(expiryTimers.current)) clearTimeout(timer);
  }, []);

  const updateExpiry = (docKey: string, dateValue: string) => {
    if (!email) return;
    setDocExpiries(prev => ({ ...prev, [docKey]: dateValue }));
    const previous = expiryTimers.current[docKey];
    if (previous) clearTimeout(previous);
    expiryTimers.current[docKey] = setTimeout(async () => {
      try {
        const res = await authFetch('/api/upload-driver-doc', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, doc_type: docKey, expires_at: dateValue || null, role: 'tecnico' }),
        });
        const json = await res.json();
        if (json.resetToPending) {
          setDocStatus(prev => ({ ...prev, [docKey]: { ...prev[docKey], status: 'pending', rejection_reason: undefined } }));
        }
      } catch {}
    }, 800);
  };

  async function uploadDoc(docKey: string, file: File) {
    if (!email || !file) return;
    setDocUploading(prev => ({ ...prev, [docKey]: true }));
    setError(null);
    try {
      const savedExpiry = docExpiries[docKey] || docStatus[docKey]?.expires_at?.slice(0, 10) || null;
      const expiresAt = savedExpiry && !isExpired(savedExpiry) ? savedExpiry : null;
      const result = await uploadDocumentFile({ file, docType: docKey, role: 'tecnico', expiresAt });
      if (result.error) {
        setError(result.error);
      } else {
        setDocStatus(prev => ({
          ...prev,
          [docKey]: { status: 'pending', expires_at: result.expiresAt || expiresAt || undefined },
        }));
        setSuccess('Documento enviado — en revisión.');
      }
    } catch {
      setError('Error al subir el documento');
    }
    setDocUploading(prev => ({ ...prev, [docKey]: false }));
  }

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!gender) { setAccountSection('cuenta-perfil'); setError('Debés seleccionar si sos Hombre o Mujer.'); return; }
    if (!firstName.trim()) { setAccountSection('cuenta-perfil'); setError('El Nombre es obligatorio.'); return; }
    if (!lastName.trim()) { setAccountSection('cuenta-perfil'); setError('El Apellido es obligatorio.'); return; }
    setLoading(true); setError(null); setSuccess(null);
    try {
      const payload = {
        email,
        gender,
        // extended
        theme_mode: themeMode,
        transport_mode: transportMode,
        vehicle_type: vehicleType,
        license_plate: licensePlate,
        nav_app: navApp,
        first_name: firstName,
        last_name: lastName,
        company,
        address,
        city,
        phone,
        pickup_range: pickupRange ? parseFloat(String(pickupRange)) : null,
        accepts_packages: acceptsPackages,
        profile_photo: profilePhoto,
      };
      try {
        const res = await authFetch('/api/tecnico/settings', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
        });
        const json = await res.json();
        if (json?.error) throw new Error(json.error);
        setSuccess('Configuración guardada en servidor.');
      } catch (apiErr) {
        // Fallback: save locally for preview if API/table not available
        try {
          localStorage.setItem('tecnico_settings_preview', JSON.stringify({
            gender,
            themeMode,
            transportMode,
            vehicleType,
            licensePlate,
            navApp,
            firstName,
            lastName,
            company,
            address,
            city,
            phone,
            pickupRange,
            acceptsPackages,
            profilePhoto,
          }));
          setLocalMode(true);
          setSuccess('Configuración guardada localmente (tabla no creada).');
        } catch (e) {
          throw apiErr;
        }
      }
    } catch (err) {
      setError('Error al guardar la configuración.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <DriverScreenLayout title="Mi cuenta" backHref="/tecnico">
      <form onSubmit={handleSave} noValidate style={{ paddingBottom: '2rem' }}>

        {/* ── HERO: Avatar + nombre + email ── */}
        <div hidden={accountSection !== null && accountSection !== 'cuenta-perfil'}>
        <div style={{
          display: 'flex', flexDirection: 'column', alignItems: 'center',
          padding: '1.5rem 1rem 1.25rem', gap: '0.6rem',
          background: 'linear-gradient(135deg, #F5C518 0%, #F58A07 100%)',
          borderRadius: '0 0 24px 24px', marginBottom: '1.25rem',
          marginLeft: '-1rem', marginRight: '-1rem', marginTop: '-1rem',
        }}>
          <div
            onClick={() => fileInputRef.current?.click()}
            style={{
              position: 'relative', width: 88, height: 88, borderRadius: '50%',
              backgroundColor: 'rgba(255,255,255,0.2)',
              backgroundImage: profilePhoto ? `url(${profilePhoto})` : 'none',
              backgroundSize: 'cover', backgroundPosition: 'center',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              cursor: 'pointer', border: '3px solid rgba(255,255,255,0.6)',
              overflow: 'hidden', flexShrink: 0, boxShadow: '0 4px 16px rgba(0,0,0,0.25)',
            }}
          >
            {!profilePhoto && (
              <svg width="36" height="36" fill="none" stroke="#172033" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
              </svg>
            )}
            <div style={{
              position: 'absolute', bottom: 0, left: 0, right: 0,
              background: 'rgba(0,0,0,0.55)', color: '#fff',
              fontSize: '0.6rem', fontWeight: 700, textAlign: 'center',
              padding: '3px 0', letterSpacing: '0.05em',
            }}>
              {uploading ? (
                <Icon name="refresh" size={12} color="#fff" />
              ) : (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <Icon name="camera" size={12} color="#fff" />
                  CAMBIAR
                </span>
              )}
            </div>
          </div>
          <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp" style={{ display: 'none' }} onChange={async (e) => {
            const file = e.target.files?.[0]; if (!file || !email) return; setUploading(true); setError(null); setSuccess(null);
            try {
              const arrayBuffer = await file.arrayBuffer(); const bytes = new Uint8Array(arrayBuffer);
              let binary = '';
              for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
              const base64 = btoa(binary);
              const res = await authFetch('/api/upload-photo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, base64, mimeType: file.type }) });
              const json = await res.json();
              if (json.url) { const photoUrl = json.url + '?t=' + Date.now(); setProfilePhoto(photoUrl); setCtxPhoto(photoUrl); setSuccess('Foto actualizada'); }
              else { setError(json.error || 'Error al subir foto'); }
            } catch { setError('Error al subir la foto'); }
            setUploading(false); if (fileInputRef.current) fileInputRef.current.value = '';
          }} />

          <div style={{ textAlign: 'center' }}>
            <p style={{ color: '#172033', fontWeight: 800, fontSize: '1.05rem', margin: 0, lineHeight: 1.2 }}>
              {firstName && lastName ? `${firstName} ${lastName}` : displayName || 'Mi perfil'}
            </p>
            <p style={{ color: '#28354a', fontSize: '0.8rem', margin: '2px 0 0', overflowWrap: 'anywhere' }}>{email}</p>
          </div>
        </div>
        </div>

        <AccountSections selected={accountSection} onSelect={setAccountSection} items={[
          { label: 'Mi perfil', description: 'Datos personales y contacto', icon: 'user', section: 'cuenta-perfil' },
          { label: 'Mis documentos', description: 'Identidad y estado de revisión', icon: 'document', section: 'cuenta-documentos', onActivate: () => setDocsOpen(true) },
          { label: 'Mi actividad profesional', description: 'Empresa', icon: 'briefcase', section: 'cuenta-actividad' },
          { label: 'Mi billetera', description: 'Saldo y movimientos', icon: 'credit-card', href: '/tecnico/billetera' },
          { label: 'Ganancias', description: 'Resumen de ganancias', icon: 'money', href: '/tecnico/ganancias' },
          { label: 'Cuenta y preferencias', description: 'Correo, tema y navegación', icon: 'settings', section: 'cuenta-preferencias' },
        ]} />

        {/* ── SECCIÓN: Soy ── */}
        <div hidden={accountSection !== 'cuenta-perfil'}>
        <Section icon="user" title="Soy" required>
          <div style={{ display: 'flex', gap: '0.75rem' }}>
            {(['hombre', 'mujer'] as const).map(g => (
              <button key={g} type="button" onClick={() => setGender(g)} style={{
                flex: 1, padding: '0.9rem 0.5rem', borderRadius: 14,
                border: gender === g ? '2px solid #F5C518' : '2px solid var(--input-border)',
                background: gender === g ? 'linear-gradient(135deg,#F5C518,#F58A07)' : 'var(--input-bg)',
                color: gender === g ? '#1C1C2E' : 'var(--input-text)',
                fontWeight: 700, fontSize: '0.95rem', cursor: 'pointer',
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
                transition: 'all 0.18s', boxShadow: gender === g ? '0 4px 12px rgba(245,197,24,0.35)' : 'none',
              }}>
                <span style={{ display: 'inline-flex' }}>
                  <Icon name="user" size={18} />
                </span>
                <span>{g === 'hombre' ? 'Hombre' : 'Mujer'}</span>
              </button>
            ))}
          </div>
          {!gender && <p style={{ color: '#ef4444', fontSize: '0.78rem', marginTop: 6 }}>Selección obligatoria</p>}
        </Section>
        </div>



        {/* ── SECCIÓN: Mis documentos ── */}
        <div id="cuenta-documentos" ref={docsRef} hidden={accountSection !== 'cuenta-documentos'} style={{ scrollMarginTop: 80 }}>
        <Section icon="paper-clip" title="Mis documentos" collapsible expanded={docsOpen} onExpandedChange={setDocsOpen}>
          <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
            Subi los siguientes documentos. Serán revisados por el equipo antes de habilitar tu cuenta.
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {TECNICO_DOC_TYPES.map(doc => {
              const ds = docStatus[doc.key];
              const isUploading = docUploading[doc.key];
              const expAt = docExpiries[doc.key] || ds?.expires_at;
              const expired = ds?.status === 'approved' && isExpired(expAt);
              const isLocked = ds?.status === 'approved' && !expired && (!doc.requiresExpiry || Boolean(expAt));
              const needsExpiry = doc.requiresExpiry && !docExpiries[doc.key] && !expAt;
              const displayStatus: DocDerivedStatus = expired ? 'expired' : ((ds?.status as DocDerivedStatus | undefined) ?? 'missing');
              return (
                <div key={doc.key} style={{ padding: '10px 12px', background: 'var(--doc-card-bg)', borderRadius: 12, border: '1px solid var(--doc-card-border)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <span style={{ display: 'inline-flex', flexShrink: 0, color: 'var(--text-secondary)' }}>
                    <Icon name={doc.icon} size={16} />
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <p style={{ margin: 0, fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-primary)', lineHeight: 1.3 }}>{doc.label}</p>
                    {doc.hint && <p style={{ margin: 0, fontSize: '0.7rem', color: 'var(--text-muted)' }}>{doc.hint}</p>}
                    {ds?.rejection_reason && <p style={{ margin: 0, fontSize: '0.7rem', color: 'var(--alert-error-text)' }}>↳ {ds.rejection_reason}</p>}
                  </div>
                  {ds && (
                    <span style={{
                      flexShrink: 0, borderRadius: 99, padding: '2px 8px', fontSize: '0.68rem', fontWeight: 700,
                      background: displayStatus === 'approved' ? 'var(--stat-success-bg)' : displayStatus === 'expired' || displayStatus === 'rejected' ? 'var(--stat-danger-bg)' : displayStatus === 'pending' ? 'var(--alert-warning-bg)' : 'var(--surface-2)',
                      color: displayStatus === 'approved' ? 'var(--stat-success-text)' : displayStatus === 'expired' || displayStatus === 'rejected' ? 'var(--stat-danger-text)' : displayStatus === 'pending' ? 'var(--alert-warning-title)' : 'var(--text-muted)',
                    }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <Icon name={displayStatus === 'approved' ? 'check' : displayStatus === 'expired' || displayStatus === 'rejected' ? 'x' : displayStatus === 'pending' ? 'clock' : 'document'} size={10} />
                        {docStatusLabel(displayStatus)}
                      </span>
                    </span>
                  )}
                  {isUploading ? (
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', flexShrink: 0 }}>Subiendo...</span>
                  ) : isLocked ? (
                    <span style={{ flexShrink: 0, padding: '5px 10px', borderRadius: 8, background: 'var(--stat-success-bg)', color: 'var(--stat-success-text)', fontSize: '0.72rem', fontWeight: 700, border: '1.5px solid var(--stat-success-border)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <Icon name="lock" size={10} />
                      Verificado
                    </span>
                  ) : needsExpiry ? (
                    <span title="Ingresá la fecha de vencimiento primero" style={{
                      flexShrink: 0, cursor: 'not-allowed', padding: '5px 10px', borderRadius: 8,
                      background: 'var(--surface-2)', color: 'var(--text-muted)',
                      fontSize: '0.72rem', fontWeight: 700, border: '1.5px solid var(--border-subtle)',
                    }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <Icon name="calendar" size={10} />
                        Fecha primero
                      </span>
                    </span>
                  ) : (
                    <label style={{
                      flexShrink: 0, cursor: 'pointer', padding: '5px 10px', borderRadius: 8,
                      background: 'var(--alert-warning-bg)',
                      color: 'var(--alert-warning-title)',
                      fontSize: '0.72rem', fontWeight: 700, border: '1.5px solid',
                      borderColor: 'var(--alert-warning-border)',
                      display: 'inline-flex', alignItems: 'center', gap: 3,
                    }}>
                      {ds?.status === 'approved' ? '↑ Resubir (vencido)' : ds ? '↑ Re-subir' : '↑ Subir'}
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp,application/pdf"
                        style={{ display: 'none' }}
                        onChange={e => {
                          const file = e.target.files?.[0];
                          e.target.value = '';
                          if (file) void uploadDoc(doc.key, file);
                        }}
                      />
                    </label>
                  )}
                  </div>
                  {doc.requiresExpiry && (
                    <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
                      <label style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <Icon name="calendar" size={10} />
                        Vence:
                      </label>
                      {isLocked ? (
                        <span style={{ fontSize: '0.75rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                          {docExpiries[doc.key] ? new Date(docExpiries[doc.key]).toLocaleDateString('es-PY') : '—'}
                        </span>
                      ) : (
                        <input
                          type="date"
                          min={new Date().toISOString().slice(0, 10)}
                          value={docExpiries[doc.key] || ''}
                          onChange={e => updateExpiry(doc.key, e.target.value)}
                          style={{ fontSize: '0.75rem', border: '1px solid var(--input-border)', borderRadius: 6, padding: '2px 6px', color: 'var(--input-text)', background: 'var(--input-bg)', outline: 'none', flex: 1 }}
                        />
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </Section>
        </div>

        {/* ── SECCIÓN: Datos personales ── */}
        <div id="cuenta-perfil" hidden={accountSection !== 'cuenta-perfil'} style={{ scrollMarginTop: 80 }}>
        <Section icon="user" title="Datos personales">
          <div style={{ display: 'grid', gap: '0.9rem', gridTemplateColumns: '1fr 1fr' }}>
            <Field label="Nombre" required>
              <input type="text" value={firstName} onChange={e => setFirstName(e.target.value)} placeholder="Juan" style={inputStyle} required />
            </Field>
            <Field label="Apellido" required>
              <input type="text" value={lastName} onChange={e => setLastName(e.target.value)} placeholder="Pérez" style={inputStyle} required />
            </Field>
          </div>
        </Section>
        </div>

        {/* ── SECCIÓN: Contacto ── */}
        <div hidden={accountSection !== 'cuenta-perfil'}>
        <Section icon="mail" title="Contacto">
          <Field label="Teléfono / WhatsApp">
            <input type="tel" value={phone} onChange={e => setPhone(e.target.value)} placeholder="+595 9XX XXX XXX" style={inputStyle} />
          </Field>
          <div style={{ display: 'grid', gap: '0.9rem', gridTemplateColumns: '1fr 1fr' }}>
            <Field label="Dirección">
              <input type="text" value={address} onChange={e => setAddress(e.target.value)} placeholder="Calle y número" style={inputStyle} />
            </Field>
            <Field label="Ciudad">
              <input type="text" value={city} onChange={e => setCity(e.target.value)} placeholder="Asunción" style={inputStyle} />
            </Field>
          </div>
        </Section>
        </div>

        <div id="cuenta-actividad" hidden={accountSection !== 'cuenta-actividad'} style={{ scrollMarginTop: 80 }}>
          <Section icon="briefcase" title="Mi actividad profesional">
            <Field label="Empresa" hint="Opcional">
              <input type="text" value={company} onChange={e => setCompany(e.target.value)} placeholder="Nombre de tu empresa" style={inputStyle} />
            </Field>
          </Section>
        </div>

        {/* ── SECCIÓN: Cuenta ── */}
        <div id="cuenta-preferencias" hidden={accountSection !== 'cuenta-preferencias'} style={{ scrollMarginTop: 80 }}>
        <Section icon="lock" title="Cuenta">
          <Field label="Correo electrónico">
            <input type="email" value={email || ''} readOnly style={{ ...inputStyle, opacity: 0.6, cursor: 'not-allowed' }} />
          </Field>
          <Field label="Tema de la app">
            <select value={themeMode} onChange={e => setThemeMode(e.target.value === 'dark' ? 'dark' : 'light')} style={inputStyle}>
              <option value="light">Claro</option>
              <option value="dark">Oscuro</option>
            </select>
          </Field>
          <Field label="APP de navegación">
            <select value={navApp} onChange={e => setNavApp(e.target.value)} style={inputStyle}>
              <option value="google_maps">Google Maps</option>
              <option value="waze">Waze</option>
            </select>
          </Field>
        </Section>
        </div>

        {/* ── Mensajes ── */}
        {success && (
          <div style={{ margin: '0 0 0.75rem', padding: '0.75rem 1rem', borderRadius: 12, background: '#f0fdf4', border: '1px solid #bbf7d0', color: '#166534', fontSize: '0.88rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Icon name="check" size={12} />
            {success}
          </div>
        )}
        {error && (
          <div style={{ margin: '0 0 0.75rem', padding: '0.75rem 1rem', borderRadius: 12, background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', fontSize: '0.88rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Icon name="exclamation" size={12} />
            {error}
          </div>
        )}

        {/* ── Botón guardar ── */}
        <button
          type="submit"
          hidden={!accountSection || accountSection === 'cuenta-documentos'}
          disabled={loading}
          style={{
            width: '100%', padding: '1rem', borderRadius: 16, border: 'none',
            background: loading ? '#f0e68c' : 'linear-gradient(135deg, #F5C518, #F58A07)',
            color: loading ? '#888' : '#1C1C2E', fontWeight: 800, fontSize: '1rem', cursor: loading ? 'not-allowed' : 'pointer',
            boxShadow: loading ? 'none' : '0 6px 20px rgba(245,197,24,0.4)',
            display: accountSection && accountSection !== 'cuenta-documentos' ? 'flex' : 'none', alignItems: 'center', justifyContent: 'center', gap: 8,
            transition: 'all 0.18s',
          }}
        >
          {loading ? (
            <>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" className="animate-spin">
                <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" strokeDasharray="31.4 31.4" strokeLinecap="round" />
              </svg>
              Guardando...
            </>
          ) : (
            <>
              <Icon name="check" size={16} />
              Guardar configuración
            </>
          )}
        </button>

        {/* ── Modo cliente ── */}
        <div hidden={accountSection !== null} style={{ marginTop: '2rem', paddingTop: '1.5rem', borderTop: '1px solid var(--border-subtle)' }}>
          <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginBottom: '0.75rem', textAlign: 'center' }}>
            ¿Querés pedir un servicio como cliente?
          </p>
          <button
            type="button"
            onClick={() => {
              saveRealRole('tecnico');
              setAppMode('cliente');
              router.push('/cliente');
            }}
            style={{
              width: '100%', padding: '0.85rem 1rem', borderRadius: 12,
              background: 'var(--bg-card)', border: '1.5px solid var(--border-subtle)',
              color: 'var(--text-primary)', fontSize: '0.95rem', fontWeight: 700,
              cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
            }}
          >
            <Icon name="user" size={16} />
            Modo cliente
          </button>
        </div>

      </form>
    </DriverScreenLayout>
  );
}

/* ── Helpers de layout ── */
function Section({ icon, title, required, collapsible, expanded, onExpandedChange, children }: { icon: React.ComponentProps<typeof Icon>['name']; title: string; required?: boolean; collapsible?: boolean; expanded?: boolean; onExpandedChange?: (open: boolean) => void; children: React.ReactNode }) {
  const [internalOpen, setInternalOpen] = useState(!collapsible);
  const open = expanded ?? internalOpen;
  return (
    <div style={{ marginBottom: '1rem', background: 'var(--card-bg)', borderRadius: 16, border: '1px solid var(--card-border)', overflow: 'hidden', boxShadow: '0 1px 4px rgba(0,0,0,0.06)' }}>
      <div
        role={collapsible ? 'button' : undefined}
        tabIndex={collapsible ? 0 : undefined}
        aria-expanded={collapsible ? open : undefined}
        onClick={collapsible ? () => {
          if (onExpandedChange) onExpandedChange(!open);
          else setInternalOpen(!open);
        } : undefined}
        onKeyDown={collapsible ? e => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          if (onExpandedChange) onExpandedChange(!open);
          else setInternalOpen(!open);
        } : undefined}
        style={{ padding: '0.75rem 1rem', borderBottom: open ? '1px solid var(--card-section-border)' : 'none', display: 'flex', alignItems: 'center', gap: 8, cursor: collapsible ? 'pointer' : 'default' }}
      >
        <span style={{ display: 'inline-flex', color: 'var(--text-muted)' }}>
          <Icon name={icon} size={16} />
        </span>
        <span style={{ fontWeight: 700, fontSize: '0.92rem', color: 'var(--text-primary)', flex: 1 }}>{title}</span>
        {required && <span style={{ color: '#ef4444', marginLeft: 2, fontSize: '0.85rem' }}>*</span>}
        {collapsible && <span style={{ fontSize: '0.85rem', color: '#9ca3af', transition: 'transform 0.2s', display: 'inline-block', transform: open ? 'rotate(90deg)' : 'rotate(0deg)' }}>›</span>}
      </div>
      {open && (
        <div style={{ padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
          {children}
        </div>
      )}
    </div>
  );
}

function Field({ label, hint, required, children }: { label: string; hint?: string; required?: boolean; children: React.ReactNode }) {
  return (
    <div>
      <div style={{ marginBottom: 5, display: 'flex', alignItems: 'center', gap: 4 }}>
        <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--label-color)' }}>{label}</label>
        {required && <span style={{ color: '#ef4444', fontSize: '0.75rem' }}>*</span>}
        {hint && <span style={{ fontSize: '0.75rem', color: '#9ca3af' }}>({hint})</span>}
      </div>
      {children}
    </div>
  );
}

const inputStyle: React.CSSProperties = {
  width: '100%', padding: '0.7rem 0.85rem', borderRadius: 10,
  border: '1.5px solid var(--input-border)', background: 'var(--input-bg)',
  fontSize: '0.92rem', color: 'var(--input-text)', outline: 'none',
  boxSizing: 'border-box',
};
