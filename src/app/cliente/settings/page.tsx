'use client';
import { useState, useRef, useEffect, useCallback } from 'react';
import { useTheme } from '@/lib/useTheme';
import ClientScreenLayout from '../components/ClientScreenLayout';
import { useClientContext } from '../context';
import { supabase } from '@/lib/supabaseClient';
import { authFetch } from '@/lib/authFetch';
import { useRouter } from 'next/navigation';
import { clearAppMode, getRealRole, TASKER_ROLES } from '@/lib/modeSwitch';
import { Icon, type IconName } from '@/components/Icon';
import AccountSections from '@/components/AccountSections';
import { uploadDocumentFile } from '@/lib/uploadDocument';
import {
  docStatusLabel,
  isExpired,
  CLIENT_DOCS as POLICY_CLIENT_DOCS,
  type DocDerivedStatus,
} from '@/lib/documentPolicy';

const CLIENT_DOC_META: Record<string, { icon: IconName; hint: string }> = {
  selfie_cedula: { icon: 'camera', hint: 'Cara y cedula visibles' },
  cedula_frente: { icon: 'document', hint: 'Con fecha de vencimiento visible' },
};

const ID_DOCS: { key: string; icon: IconName; label: string; hint: string; requiresExpiry: boolean }[] =
  POLICY_CLIENT_DOCS.map(def => ({
    key: def.key,
    label: def.label,
    requiresExpiry: def.requiresExpiry,
    icon: CLIENT_DOC_META[def.key]?.icon ?? 'document',
    hint: CLIENT_DOC_META[def.key]?.hint ?? '',
  }));

function StarDisplay({ rating, total }: { rating: number; total: number }) {
  if (!rating) return null;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6 }}>
      <div style={{ display: 'flex', gap: 1 }}>
        {[1, 2, 3, 4, 5].map(s => (
          <Icon key={s} name="star" size={14} color={rating >= s ? '#f59e0b' : '#d1d5db'} />
        ))}
      </div>
      <span style={{ fontWeight: 700, color: 'var(--text-primary)', fontSize: '0.92rem' }}>{Number(rating).toFixed(1)}</span>
      <span style={{ color: 'var(--text-secondary)', fontSize: '0.78rem' }}>({total} {total === 1 ? 'calificación' : 'calificaciones'})</span>
    </div>
  );
}

function ThemeSelector() {
  const { theme, setTheme } = useTheme();
  return (
    <select
      value={theme}
      onChange={e => setTheme(e.target.value === 'dark' ? 'dark' : 'light')}
      style={{
        width: '100%', padding: '0.7rem 0.85rem', borderRadius: 10,
        border: '1.5px solid var(--input-border)', background: 'var(--input-bg)',
        fontSize: '0.92rem', color: 'var(--input-text)', outline: 'none',
        boxSizing: 'border-box',
      }}
    >
      <option value="light">Claro</option>
      <option value="dark">Oscuro</option>
    </select>
  );
}

export default function ClientSettingsPage() {
  const {
    email, displayName, profilePhoto, setProfilePhoto,
    phone, setPhone, avgRating, totalRatings,
  } = useClientContext();

  const router = useRouter();
  const [realRole] = useState<string | null>(() => {
    try { return getRealRole(); } catch { return null; }
  });
  const isTasker = realRole !== null && TASKER_ROLES.includes(realRole);

  const [nameInput, setNameInput] = useState(displayName);
  const [phoneInput, setPhoneInput] = useState(phone);
  const [savingProfile, setSavingProfile] = useState(false);
  const [accountSection, setAccountSection] = useState<string | null>(null);

  // Sync inputs when context values load asynchronously (async profile fetch in layout)
  useEffect(() => { if (phone) setPhoneInput(phone); }, [phone]);
  useEffect(() => { if (displayName) setNameInput(displayName); }, [displayName]);

  const [newPass, setNewPass] = useState('');

  const [toast, setToast] = useState('');
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ── Identity verification ────────────────────────────────────────────────
  const [idOpen,      setIdOpen]      = useState(false);
  const [isVerified,  setIsVerified]  = useState(false);
  const [idDocs,      setIdDocs]      = useState<Record<string, { status: string; rejection_reason?: string; expires_at?: string }>>({});
  const [idExpiries,  setIdExpiries]  = useState<Record<string, string>>({});
  const [idUploading, setIdUploading] = useState<Record<string, boolean>>({});

  const loadIdDocs = useCallback(async () => {
    if (!email) return;
    try {
      const res  = await authFetch(`/api/upload-driver-doc?email=${encodeURIComponent(email)}`);
      const json = await res.json();
      const clientDocs = (json.docs || []).filter((d: { role: string }) => d.role === 'client');
      const sm: Record<string, { status: string; rejection_reason?: string; expires_at?: string }> = {};
      const ex: Record<string, string> = {};
      for (const d of clientDocs) {
        sm[d.doc_type] = { status: d.status, rejection_reason: d.rejection_reason, expires_at: d.expires_at };
        if (d.expires_at) ex[d.doc_type] = d.expires_at.substring(0, 10);
      }
      setIdDocs(sm);
      setIdExpiries(ex);
    } catch { /* non-fatal */ }
  }, [email]);

  const loadVerified = useCallback(async () => {
    if (!email) return;
    try {
      const res  = await authFetch(`/api/client-profile?email=${encodeURIComponent(email)}`);
      const json = await res.json();
      setIsVerified(json.profile?.is_verified === true);
    } catch { /* non-fatal */ }
  }, [email]);

  useEffect(() => { loadIdDocs(); loadVerified(); }, [loadIdDocs, loadVerified]);

  const idExpiryTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  useEffect(() => () => {
    for (const timer of Object.values(idExpiryTimers.current)) clearTimeout(timer);
  }, []);

  function updateIdExpiry(docKey: string, dateValue: string) {
    setIdExpiries(p => ({ ...p, [docKey]: dateValue }));
    if (!email || !idDocs[docKey]) return;
    const previous = idExpiryTimers.current[docKey];
    if (previous) clearTimeout(previous);
    idExpiryTimers.current[docKey] = setTimeout(async () => {
      try {
        const res = await authFetch('/api/upload-driver-doc', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, doc_type: docKey, expires_at: dateValue || null, role: 'client' }),
        });
        const json = await res.json();
        if (json.resetToPending) {
          setIdDocs(p => ({ ...p, [docKey]: { ...p[docKey], status: 'pending', rejection_reason: undefined } }));
        }
      } catch { /* non-fatal */ }
    }, 800);
  }

  const uploadIdDoc = async (docType: string, file: File) => {
    if (!email) return;
    setIdUploading(p => ({ ...p, [docType]: true }));
    try {
      const savedExpiry = idExpiries[docType] || idDocs[docType]?.expires_at?.slice(0, 10) || null;
      const expiresAt = savedExpiry && !isExpired(savedExpiry) ? savedExpiry : null;
      const result = await uploadDocumentFile({ file, docType, role: 'client', expiresAt });
      if (result.error) {
        showToast('Error: ' + result.error);
      } else {
        setIdDocs(p => ({
          ...p,
          [docType]: { ...p[docType], status: 'pending', rejection_reason: undefined, expires_at: result.expiresAt || expiresAt || undefined },
        }));
        showToast('Documento enviado - pendiente de revision');
      }
    } catch { showToast('Error al subir documento'); }
    setIdUploading(p => ({ ...p, [docType]: false }));
  };

  const showToast = (msg: string) => { setToast(msg); setTimeout(() => setToast(''), 3500); };

  const handlePhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !email) return;
    setUploading(true);
    try {
      const arrayBuffer = await file.arrayBuffer();
      const bytes = new Uint8Array(arrayBuffer);
      let binary = '';
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      const base64 = btoa(binary);
      const res = await authFetch('/api/upload-photo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, base64, mimeType: file.type, role: 'client' }),
      });
      const json = await res.json();
      if (json.url) { setProfilePhoto(json.url + '?t=' + file.lastModified); showToast('Foto actualizada'); }
      else showToast(json.error || 'Error al subir foto');
    } catch { showToast('Error de conexión'); }
    setUploading(false);
  };

  const handleSaveAll = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    try {
      const res = await authFetch('/api/client-profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, display_name: nameInput, phone: phoneInput }),
      });
      const json = await res.json();
      if (json.error) { showToast('Error: ' + json.error); setSavingProfile(false); return; }
      setPhone(phoneInput);
    } catch { showToast('Error de conexión'); setSavingProfile(false); return; }

    if (newPass) {
      if (newPass.length < 6) { showToast('La contraseña debe tener al menos 6 caracteres'); setSavingProfile(false); return; }
      const { error } = await supabase.auth.updateUser({ password: newPass });
      if (error) { showToast('Error: ' + error.message); setSavingProfile(false); return; }
      setNewPass('');
    }

    setSavingProfile(false);
    showToast('Configuracion guardada');
  };

  return (
    <ClientScreenLayout title="Mi cuenta">
      <form onSubmit={handleSaveAll}>

        <AccountSections selected={accountSection} onSelect={setAccountSection} items={[
          { label: 'Mi perfil', description: 'Nombre, foto y contacto', icon: 'user', section: 'cuenta-perfil' },
          { label: 'Verificación de identidad', description: 'Documentos y estado de revisión', icon: 'shield', section: 'cuenta-documentos', onActivate: () => setIdOpen(true) },
          { label: 'Mis direcciones', description: 'Lugares guardados', icon: 'map-pin', href: '/cliente/direcciones' },
          { label: 'Cuenta y seguridad', description: 'Correo y contraseña', icon: 'lock', section: 'cuenta-seguridad' },
          { label: 'Preferencias', description: 'Tema de la app', icon: 'settings', section: 'cuenta-preferencias' },
        ]} />

        {/* ── Perfil ── */}
        <div id="cuenta-perfil" className="client-form-card" hidden={accountSection !== 'cuenta-perfil'} style={{ scrollMarginTop: 80 }}>
          <h3 className="client-form-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Icon name="user" size={16} />
            Mi Perfil
          </h3>

          <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', marginBottom: '1.25rem' }}>
            <div
              onClick={() => fileInputRef.current?.click()}
              style={{
                width: 82, height: 82, borderRadius: '50%', flexShrink: 0,
                backgroundColor: '#f3f4f6',
                backgroundImage: profilePhoto ? `url(${profilePhoto})` : 'none',
                backgroundSize: 'cover', backgroundPosition: 'center',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                cursor: 'pointer', position: 'relative', overflow: 'hidden',
                border: '3px solid #10b981',
              }}
            >
              {!profilePhoto && (
                <span style={{ display: 'flex', color: '#111' }}>
                  {displayName?.[0]?.toUpperCase() || <Icon name="user" size={22} />}
                </span>
              )}
              <div style={{
                position: 'absolute', bottom: 0, left: 0, right: 0,
                background: 'rgba(0,0,0,0.5)', color: '#fff',
                fontSize: '0.6rem', textAlign: 'center', padding: '3px 0',
              }}>
                {uploading ? '...' : 'Cambiar'}
              </div>
            </div>
            <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp"
              style={{ display: 'none' }} onChange={handlePhotoChange} />
            <div>
              <div style={{ fontWeight: 700, fontSize: '1rem', color: 'var(--text-primary)' }}>
                {displayName || email?.split('@')[0]}
              </div>
              <div style={{ fontSize: '0.82rem', color: '#6b7280', marginTop: 2 }}>{email}</div>
              {isVerified && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginTop: 4, padding: '2px 10px', borderRadius: 99, background: '#d1fae5', color: '#065f46', fontSize: '0.72rem', fontWeight: 700 }}>
                  <Icon name="check" size={12} color="#065f46" />
                  Identidad verificada
                </span>
              )}
              <StarDisplay rating={avgRating} total={totalRatings} />
            </div>
          </div>

          <div className="client-form-grid">
            <div>
              <label className="client-form-label">Nombre para mostrar</label>
              <input className="client-form-input" value={nameInput}
                onChange={e => setNameInput(e.target.value)} placeholder="Tu nombre" />
            </div>
            <div>
              <label className="client-form-label">Teléfono / WhatsApp</label>
              <input className="client-form-input" value={phoneInput} type="tel"
                onChange={e => setPhoneInput(e.target.value)} placeholder="+595 9xx xxx xxx" />
            </div>
          </div>
        </div>

        {/* ── Verificar identidad ── */}
        {(() => {
          const approvedCount = ID_DOCS.filter(d => {
            const ds = idDocs[d.key];
            return ds?.status === 'approved' && !isExpired(ds.expires_at);
          }).length;
          const hasRejected   = ID_DOCS.some(d => idDocs[d.key]?.status === 'rejected');
          const hasExpired    = ID_DOCS.some(d => idDocs[d.key]?.status === 'approved' && isExpired(idDocs[d.key]?.expires_at));
          const allApproved   = approvedCount === ID_DOCS.length;
          const verifiedActive = isVerified && allApproved && !hasExpired;
          const bgCol    = verifiedActive ? 'var(--stat-success-bg)' : hasRejected || hasExpired ? 'var(--alert-error-bg)' : approvedCount > 0 ? 'var(--alert-warning-bg)' : 'var(--surface-2)';
          const bdCol    = verifiedActive ? 'var(--stat-success-border)' : hasRejected || hasExpired ? 'var(--alert-error-border)' : approvedCount > 0 ? 'var(--alert-warning-border)' : 'var(--border-subtle)';
          const headerIcon: IconName = verifiedActive ? 'check' : hasRejected || hasExpired ? 'x' : approvedCount > 0 ? 'clock' : 'document';
          return (
            <div id="cuenta-documentos" className="client-form-card" hidden={accountSection !== 'cuenta-documentos'} style={{ padding: 0, overflow: 'hidden', scrollMarginTop: 80 }}>
              <button
                type="button"
                aria-expanded={idOpen}
                onClick={() => setIdOpen(p => !p)}
                style={{
                  width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  padding: '1rem 1.25rem', border: 'none', background: bgCol, cursor: 'pointer', outline: 'none',
                  borderBottom: idOpen ? `1.5px solid ${bdCol}` : 'none',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <Icon name={headerIcon} size={16} color={verifiedActive ? '#10b981' : hasRejected || hasExpired ? '#ef4444' : approvedCount > 0 ? '#f59e0b' : 'var(--text-muted)'} />
                  <div style={{ textAlign: 'left' }}>
                    <p style={{ margin: 0, fontWeight: 800, fontSize: '0.9rem', color: 'var(--text-primary)' }}>Verificar tu identidad</p>
                    <p style={{ margin: '2px 0 0', fontSize: '0.73rem', color: 'var(--text-secondary)' }}>
                      {verifiedActive ? 'Identidad verificada — badge activo en tu perfil'
                        : hasExpired ? `${approvedCount}/${ID_DOCS.length} aprobados · cédula vencida`
                        : isVerified ? `${approvedCount}/${ID_DOCS.length} aprobados · en revisión`
                        : allApproved ? 'Documentos enviados — en revisión'
                        : hasRejected ? `${approvedCount}/${ID_DOCS.length} aprobados · documentos rechazados`
                        : approvedCount > 0 ? `${approvedCount}/${ID_DOCS.length} aprobados · opcional`
                        : 'Opcional · obtené el badge Verificado'}
                    </p>
                  </div>
                </div>
                <span style={{ fontSize: '1rem', color: 'var(--text-muted)', flexShrink: 0 }}>{idOpen ? '∧' : '∨'}</span>
              </button>

              {idOpen && (
                <div style={{ padding: '1rem 1.25rem', display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <p style={{ margin: '0 0 4px', fontSize: '0.78rem', color: 'var(--text-muted)', lineHeight: 1.5 }}>
                    Subi los dos documentos para obtener el <strong>badge Verificado</strong> en tu perfil.
                    Es completamente opcional — el admin lo revisará y te avisará por email.
                  </p>

                  {ID_DOCS.map(doc => {
                    const ds        = idDocs[doc.key];
                    const isUp      = idUploading[doc.key];
                    const expAt     = idExpiries[doc.key] || ds?.expires_at;
                    const expired   = ds?.status === 'approved' && isExpired(expAt);
                    const isLocked  = ds?.status === 'approved' && !expired && (!doc.requiresExpiry || Boolean(expAt));
                    const needsDate = doc.requiresExpiry && !expAt;
                    const displayStatus: DocDerivedStatus = expired ? 'expired' : ((ds?.status as DocDerivedStatus | undefined) ?? 'missing');
                    return (
                      <div key={doc.key}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', background: 'var(--input-bg)', borderRadius: 12, border: '1px solid var(--border-subtle)' }}>
                          <span style={{ display: 'inline-flex', flexShrink: 0, color: 'var(--text-secondary)' }}>
                            <Icon name={doc.icon} size={16} />
                          </span>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <p style={{ margin: 0, fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-primary)', lineHeight: 1.3 }}>{doc.label}</p>
                            <p style={{ margin: 0, fontSize: '0.7rem', color: 'var(--text-muted)' }}>{doc.hint}</p>
                            {ds?.rejection_reason && <p style={{ margin: 0, fontSize: '0.7rem', color: '#dc2626' }}>↳ {ds.rejection_reason}</p>}
                          </div>
                          {ds && (
                            <span style={{ flexShrink: 0, borderRadius: 99, padding: '2px 8px', fontSize: '0.68rem', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 4,
                              background: displayStatus === 'approved' ? '#d1fae5' : displayStatus === 'expired' || displayStatus === 'rejected' ? '#fee2e2' : displayStatus === 'pending' ? '#fef3c7' : '#f3f4f6',
                              color: displayStatus === 'approved' ? '#065f46' : displayStatus === 'expired' || displayStatus === 'rejected' ? '#991b1b' : displayStatus === 'pending' ? '#92400e' : '#6b7280',
                            }}>
                              <Icon name={displayStatus === 'approved' ? 'check' : displayStatus === 'expired' || displayStatus === 'rejected' ? 'x' : displayStatus === 'pending' ? 'clock' : 'document'} size={10} />
                              {docStatusLabel(displayStatus)}
                            </span>
                          )}
                          {isUp ? (
                            <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', flexShrink: 0 }}>Subiendo...</span>
                          ) : isLocked ? (
                            <span style={{ flexShrink: 0, padding: '5px 10px', borderRadius: 8, background: 'var(--doc-verified-bg)', color: 'var(--doc-verified-text)', fontSize: '0.72rem', fontWeight: 700, border: '1.5px solid var(--doc-verified-border)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                              <Icon name="lock" size={12} color="var(--doc-verified-text)" />
                              Ok
                            </span>
                          ) : needsDate ? (
                            <span style={{ flexShrink: 0, cursor: 'not-allowed', padding: '5px 10px', borderRadius: 8, background: 'var(--doc-disabled-bg)', color: 'var(--doc-disabled-text)', fontSize: '0.72rem', fontWeight: 700, border: '1.5px solid var(--doc-disabled-border)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                              <Icon name="calendar" size={12} color="var(--doc-disabled-text)" />
                              Fecha primero
                            </span>
                          ) : (
                            <label style={{ flexShrink: 0, cursor: 'pointer', padding: '5px 10px', borderRadius: 8, background: ds?.status === 'rejected' ? '#fff7f7' : '#f0f9ff', color: ds?.status === 'rejected' ? '#dc2626' : '#0284c7', fontSize: '0.72rem', fontWeight: 700, border: '1.5px solid', borderColor: ds?.status === 'rejected' ? '#fca5a5' : '#bae6fd', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                              {ds ? '↑ Re-subir' : '↑ Subir'}
                              <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" style={{ display: 'none' }} onChange={e => { const f = e.target.files?.[0]; if (f) uploadIdDoc(doc.key, f); e.target.value = ''; }} />
                            </label>
                          )}
                        </div>
                        {doc.requiresExpiry && !isLocked && (
                          <div style={{ marginTop: 4, paddingLeft: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>Vencimiento cédula:</span>
                            <input type="date" min={new Date().toISOString().slice(0, 10)} value={idExpiries[doc.key] || ''} onChange={e => updateIdExpiry(doc.key, e.target.value)} style={{ fontSize: '0.78rem', padding: '3px 8px', borderRadius: 8, border: '1.5px solid var(--input-border)', background: 'var(--input-bg)', color: 'var(--input-text)' }} />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })()}

        {/* ── Cuenta ── */}
        <div id="cuenta-seguridad" className="client-form-card" hidden={accountSection !== 'cuenta-seguridad'} style={{ scrollMarginTop: 80 }}>
          <h3 className="client-form-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Icon name="lock" size={16} />
            Cuenta
          </h3>
          <div className="client-form-grid">
            <div>
              <label className="client-form-label">Email</label>
              <input className="client-form-input" value={email} readOnly style={{ opacity: 0.6 }} />
            </div>
            <div>
              <label className="client-form-label">Nueva contraseña <span style={{ color: '#9ca3af', fontWeight: 400 }}>(opcional)</span></label>
              <input className="client-form-input" type="password" placeholder="Mínimo 6 caracteres"
                value={newPass} onChange={e => setNewPass(e.target.value)} />
            </div>
          </div>
        </div>

        {/* ── Tema ── */}
        <div id="cuenta-preferencias" className="client-form-card" hidden={accountSection !== 'cuenta-preferencias'} style={{ scrollMarginTop: 80 }}>
          <h3 className="client-form-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Icon name="sun" size={16} />
            Tema de la app
          </h3>
          <ThemeSelector />
        </div>

        {/* ── Toast ── */}
        {toast && <div className="client-toast">{toast}</div>}

        {/* ── Botón único guardar ── */}
        <button
          type="submit"
          hidden={accountSection !== 'cuenta-perfil' && accountSection !== 'cuenta-seguridad'}
          disabled={savingProfile}
          style={{
            width: '100%', padding: '1rem', borderRadius: 16, border: 'none',
            background: savingProfile ? '#f0e68c' : 'linear-gradient(135deg, #10b981, #059669)',
            color: savingProfile ? '#888' : '#fff', fontWeight: 800, fontSize: '1rem',
            cursor: savingProfile ? 'not-allowed' : 'pointer',
            boxShadow: savingProfile ? 'none' : '0 6px 20px rgba(16,185,129,0.35)',
            display: accountSection === 'cuenta-perfil' || accountSection === 'cuenta-seguridad' ? 'flex' : 'none', alignItems: 'center', justifyContent: 'center', gap: 8,
            transition: 'all 0.18s', marginBottom: '1rem',
          }}
        >
          {savingProfile ? (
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

        {/* ── Modo Tasker — solo visible para driver/tecnico en modo cliente ── */}
        {isTasker && !accountSection && (
          <div style={{ marginTop: '2rem', paddingTop: '1.5rem', borderTop: '1px solid var(--border-subtle)' }}>
            <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginBottom: '0.75rem', textAlign: 'center' }}>
              Volver a tu panel de trabajo
            </p>
            <button
              type="button"
              onClick={() => {
                clearAppMode();
                router.push(realRole === 'driver' ? '/driver' : '/tecnico');
              }}
              style={{
                width: '100%', padding: '0.85rem 1rem', borderRadius: 12,
                background: 'linear-gradient(135deg, #F5C518, #F58A07)',
                border: 'none', color: '#1C1C2E', fontSize: '0.95rem', fontWeight: 700,
                cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
                boxShadow: '0 4px 14px rgba(245,197,24,0.35)',
              }}
            >
              <Icon name="bolt" size={16} />
              Modo Tasker
            </button>
          </div>
        )}

      </form>
    </ClientScreenLayout>
  );
}
