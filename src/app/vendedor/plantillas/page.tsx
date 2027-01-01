'use client';
import { cloneElement, isValidElement, useId, useState, useEffect, useRef, type ReactNode } from 'react';
import Link from 'next/link';
import { supabase } from '@/lib/supabaseClient';
import { contrastRatio, featuredStoreProducts, loadStoreProducts, mergeStoreTemplate, recentProductsTitle, storeCategories, storeCategoryLabel, storeSectionOrder, STORE_FONT_OPTIONS, STORE_SECTION_ORDER } from '@/app/tienda/storePresentation';
import { gs } from '@/app/tienda/data';
import type { DbProduct } from '@/types/market';
import { restoreStoreDraft, serializeStoreDraft } from './storeDraft';
import StorePreviewFrame from './StorePreviewFrame';
import ImageCropper from './ImageCropper';

/* ═══════════════════════════════════════════════════════════════
   TYPES
   ═══════════════════════════════════════════════════════════════ */
export interface StoreTemplateConfig {
  templateId: 'vitrina';
  storeSlug: string;
  storeName: string;
  logoEmoji: string;
  whatsapp: string;
  heroTagline: string;
  heroDescription: string;
  heroGrad1: string;
  heroGrad2: string;
  accentColor: string;
  accentText: string;
  statNum: string;
  statLabel: string;
  robotEnabled: boolean;
  categories: string[];
  // Secciones visibles (undefined = visible)
  showReviewsStrip?: boolean;
  showHeroSearch?: boolean;
  showInfoBar?: boolean;
  showMasVendidos?: boolean;
  showStats?: boolean;
  showWhatsApp?: boolean;
  // Contenido personalizable
  reviewsCount?: string;
  reviewsAvatars?: string[];
  heroSearchPlaceholder?: string;
  masVendidosTitle?: string;
  // Orden de secciones
  sectionOrder?: string[];
  // Tipografía
  heroTitleFontSize?: number;
  heroTitleColor?: string;
  heroDescFontSize?: number;
  heroDescColor?: string;
  sectionTitleColor?: string;
  // Botones y fondo
  btnRadius?: number;
  bodyBg?: string;
  // Logo como imagen
  logoImage?: string;
  // Robot
  robotLabel?: string;
  // Breadcrumb
  showBreadcrumb?: boolean;
  // Alineación de secciones
  sectionAlignment?: Record<string, 'left' | 'center' | 'right'>;
  // SEO
  seoTitle?: string;
  seoDescription?: string;
  seoKeywords?: string;
  // Cover image for hero
  heroCoverImage?: string;
  // Typography font
  storeFont?: string;
  // About section
  aboutText?: string;
  aboutImage?: string;
  showAbout?: boolean;
  showStoreChip?: boolean;
  // Hero block order & alignment
  heroBlockOrder?: string[];
  heroBlockAlignment?: Record<string, 'left' | 'center' | 'right'>;
  featuredProductIds?: string[];
  showBusinessHours?: boolean;
  showStoreLocation?: boolean;
  pickupCity?: string;
  openFrom?: string;
  openTo?: string;
  openDays?: string[];
}

const DEFAULTS: StoreTemplateConfig = {
  templateId:       'vitrina',
  storeSlug:        'mi-tienda',
  storeName:        'Mi Tienda',
  logoEmoji:        '🏪',
  whatsapp:         '',
  heroTagline:      'Comprá, ofertá y negociá\nal mejor precio',
  heroDescription:  'Encontrá productos seleccionados para vos.',
  heroGrad1:        '#0b1220',
  heroGrad2:        '#14213d',
  accentColor:      '#F5C518',
  accentText:       '#0b1220',
  statNum:          '0',
  statLabel:        'Productos',
  robotEnabled:     true,
  categories:       ['Todos'],
  showReviewsStrip: false,
  showStoreChip:    true,
  showHeroSearch:   true,
  showInfoBar:      true,
  showMasVendidos:  true,
  showStats:        true,
  showWhatsApp:     true,
  heroSearchPlaceholder: 'Buscar productos...',
  masVendidosTitle: 'Productos recientes',
  sectionOrder:      ['hero', 'infoBar', 'about', 'categories', 'masVendidos', 'products'],
  storeFont:         '',
  showAbout:         true,
  heroTitleFontSize: 28,
  heroTitleColor:    '#ffffff',
  heroDescFontSize:  14,
  heroDescColor:     '#94a3b8',
  sectionTitleColor: '#0f172a',
  btnRadius:         8,
  bodyBg:            '#f8fafc',
  robotLabel:        'Robot Negociador',
  showBreadcrumb:    true,
};
const TEMPLATE_KEYS: (keyof StoreTemplateConfig)[] = [
  ...Object.keys(DEFAULTS) as (keyof StoreTemplateConfig)[],
  'logoImage', 'heroCoverImage', 'aboutText', 'aboutImage', 'heroBlockOrder', 'heroBlockAlignment',
  'sectionAlignment', 'seoTitle', 'seoDescription', 'seoKeywords',
  'featuredProductIds', 'showBusinessHours', 'showStoreLocation',
];
const draftKey = (vendorId: string) => `tukitask_store_draft_${vendorId}`;

function normalizeConfig(stored: Partial<StoreTemplateConfig>, vendorId: string): StoreTemplateConfig {
  return {
    ...DEFAULTS, ...stored, storeSlug: vendorId, sectionOrder: storeSectionOrder(stored.sectionOrder),
    masVendidosTitle: recentProductsTitle(stored.masVendidosTitle),
    heroBlockOrder: (stored.heroBlockOrder ?? DEFAULT_HERO_BLOCK_ORDER).filter(id => id !== 'reviews'),
  };
}

/* ═══════════════════════════════════════════════════════════════
   PALETTES
   ═══════════════════════════════════════════════════════════════ */
const PALETTES = [
  { name: 'TukiOro',     grad1: '#0b1220', grad2: '#14213d', accent: '#F5C518', text: '#0b1220' },
  { name: 'Medianoche',  grad1: '#0f0f1a', grad2: '#1a1a2e', accent: '#a855f7', text: '#fff'    },
  { name: 'Bosque',      grad1: '#0d1f13', grad2: '#1a3a27', accent: '#4ade80', text: '#0d1f13' },
  { name: 'Océano',      grad1: '#0c1a2e', grad2: '#0e3054', accent: '#38bdf8', text: '#0c1a2e' },
  { name: 'Fuego',       grad1: '#1a0a00', grad2: '#2d1100', accent: '#f97316', text: '#1a0a00' },
  { name: 'Rosa Neon',   grad1: '#1a0515', grad2: '#2d0d20', accent: '#f472b6', text: '#1a0515' },
];

/* ═══════════════════════════════════════════════════════════════
   SECTION META
   ═══════════════════════════════════════════════════════════════ */
const SECTION_LABELS: Record<string, string> = {
  hero:        '🎨 Hero / Portada',
  infoBar:     'ℹ️ Barra de info',
  about:       '📖 Sobre la tienda',
  categories:  '🏷️ Categorías',
  masVendidos: 'Productos recientes',
  products:    '📦 Productos',
};
const DEFAULT_SECTION_ORDER = STORE_SECTION_ORDER;
const DEFAULT_HERO_BLOCK_ORDER = ['header', 'description', 'search', 'stats'];
const HERO_BLOCK_LABELS: Record<string, string> = {
  header:      '🖼️ Logo + Nombre + Título',
  description: '📄 Descripción',
  search:      '🔍 Buscador',
  stats:       '📊 Stats + Robot + WhatsApp',
};
const EDITOR_SECTIONS = [
  { id: 'identity', label: 'Identidad', description: 'Presentá tu negocio con su nombre, logo y contacto.' },
  { id: 'cover', label: 'Portada', description: 'Elegí el mensaje y la imagen que verán tus clientes.' },
  { id: 'design', label: 'Diseño', description: 'Personalizá los colores, la tipografía y los detalles visuales.' },
  { id: 'content', label: 'Contenido', description: 'Organizá las secciones y revisá tus categorías.' },
  { id: 'publish', label: 'Publicación', description: 'Guardá los cambios y compartí el enlace de tu tienda.' },
] as const;

/* ═══════════════════════════════════════════════════════════════
   MINI PREVIEW — renders a scaled-down version of Template 1
   ═══════════════════════════════════════════════════════════════ */
function MiniPreview({ cfg, products, categoryLabels, productsLoading, productsError, verified, mode = 'desktop' }: {
  cfg: StoreTemplateConfig; products: DbProduct[]; categoryLabels: Record<string, string>;
  productsLoading: boolean; productsError: boolean; verified: boolean; mode?: 'mobile' | 'desktop';
}) {
  const acc         = cfg.accentColor;
  const grad        = `linear-gradient(135deg, ${cfg.heroGrad1} 0%, ${cfg.heroGrad2} 100%)`;
  const searchPH    = cfg.heroSearchPlaceholder || 'Buscar productos...';
  const selectedProducts = featuredStoreProducts(products, cfg.featuredProductIds);
  const masVTitle = Array.isArray(cfg.featuredProductIds) && recentProductsTitle(cfg.masVendidosTitle) === 'Productos recientes'
    ? 'Productos destacados' : recentProductsTitle(cfg.masVendidosTitle);
  const titleSz     = (cfg.heroTitleFontSize ?? 28) / 1.8;
  const titleClr    = cfg.heroTitleColor ?? '#ffffff';
  const descSz      = (cfg.heroDescFontSize ?? 14) / 1.4;
  const descClr     = cfg.heroDescColor ?? '#94a3b8';
  const secTitleClr = cfg.sectionTitleColor ?? '#0f172a';
  const radius      = Math.max(2, (cfg.btnRadius ?? 8) / 1.6);
  const bodyBg      = cfg.bodyBg ?? '#f8fafc';
  const order       = storeSectionOrder(cfg.sectionOrder);
  const fontCss     = STORE_FONT_OPTIONS.find(f => f.value === (cfg.storeFont ?? ''))?.css ?? 'system-ui,sans-serif';

  /* ── Section elements ── */
  const hbo = cfg.heroBlockOrder ?? DEFAULT_HERO_BLOCK_ORDER;
  const hba = cfg.heroBlockAlignment ?? {};
  const hAlign = (id: string) => {
    const a = (hba[id] ?? 'left') as 'left' | 'center' | 'right';
    return a === 'center' ? { display: 'flex', justifyContent: 'center' }
         : a === 'right'  ? { display: 'flex', justifyContent: 'flex-end' }
         : { display: 'flex', justifyContent: 'flex-start' };
  };
  const heroBlocks: Record<string, ReactNode> = {
    header: (
      <div style={{ ...hAlign('header'), marginBottom: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <div style={{ width: 28, height: 28, background: `${acc}22`, border: `1.5px solid ${acc}55`, borderRadius: 8, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14, flexShrink: 0, overflow: 'hidden' }}>
            {cfg.logoImage ? <img src={cfg.logoImage} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : cfg.logoEmoji}
          </div>
          <div>
            {cfg.showStoreChip !== false && (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3, background: `${acc}18`, border: `1px solid ${acc}40`, borderRadius: 10, padding: '1px 7px', marginBottom: 3 }}>
                <span style={{ fontSize: 9, fontWeight: 700, color: acc, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{cfg.storeName}</span>
              </div>
            )}
            <div style={{ fontSize: titleSz, fontWeight: 900, color: titleClr, lineHeight: 1.2, whiteSpace: 'pre-line' }}>{cfg.heroTagline}</div>
          </div>
        </div>
      </div>
    ),
    description: (
      <div style={{ textAlign: (hba['description'] ?? 'left') as 'left' | 'center' | 'right', fontSize: descSz, color: descClr, marginBottom: 7, lineHeight: 1.45 }}>{cfg.heroDescription}</div>
    ),
    search: cfg.showHeroSearch !== false ? (
      <div style={{ ...hAlign('search'), marginBottom: 10 }}>
        <div style={{ display: 'flex', gap: 4, width: '100%' }}>
          <div style={{ flex: 1, background: 'rgba(255,255,255,0.09)', border: '1px solid rgba(255,255,255,0.18)', borderRadius: radius, height: 20, display: 'flex', alignItems: 'center', padding: '0 7px', overflow: 'hidden' }}>
            <span style={{ fontSize: 9, color: 'rgba(255,255,255,0.7)', whiteSpace: 'nowrap' }}>{searchPH}</span>
          </div>
          <div style={{ background: acc, color: cfg.accentText, borderRadius: radius, padding: '0 8px', fontSize: 9, fontWeight: 700, display: 'flex', alignItems: 'center', flexShrink: 0 }}>Buscar</div>
        </div>
      </div>
    ) : null,
    stats: (
      <div style={hAlign('stats')}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
          {cfg.showStats !== false && (
            <>
              <div><div style={{ fontSize: 11, fontWeight: 900, color: acc }}>{productsLoading ? '…' : productsError ? '—' : products.length}</div><div style={{ fontSize: 6.5, color: descClr }}>Productos</div></div>
              {cfg.robotEnabled && <div><div style={{ fontSize: 11 }}>🤖</div><div style={{ fontSize: 6.5, color: descClr }}>{cfg.robotLabel ?? 'Robot'}</div></div>}
            </>
          )}
          {cfg.showWhatsApp !== false && cfg.whatsapp.replace(/\D/g, '').replace(/^0/, '').length >= 9 && (
            <div style={{ marginLeft: 'auto', background: '#25D366', color: '#fff', borderRadius: radius, padding: '3px 7px', fontSize: 7, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 3 }}>
              <span>📱</span> WhatsApp
            </div>
          )}
        </div>
      </div>
    ),
  };
  const heroEl = (
    <div style={{ backgroundImage: cfg.heroCoverImage ? `linear-gradient(rgba(0,0,0,0.6),rgba(0,0,0,0.6)), url(${cfg.heroCoverImage})` : grad, backgroundSize: 'cover', backgroundPosition: 'center', padding: '24px 16px 20px', position: 'relative', overflow: 'hidden' }}>
      <div style={{ position: 'absolute', top: -24, right: -24, width: 100, height: 100, background: `radial-gradient(circle, ${acc}20 0%, transparent 70%)`, borderRadius: '50%' }} />
      {hbo.map(id => heroBlocks[id] ? <div key={id}>{heroBlocks[id]}</div> : null)}
    </div>
  );

  const infoBarEl = cfg.showInfoBar !== false && verified ? (
    <div style={{ background: '#fff', borderBottom: '1px solid #e2e8f0', padding: '4px 10px' }}>
      <span style={{ fontSize: 9, fontWeight: 700, color: '#15803d' }}>✓ Tienda verificada</span>
    </div>
  ) : null;

  const catsEl = (
    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', padding: '8px 10px 4px', background: bodyBg }}>
      {['Todos', ...storeCategories(products, categoryLabels).filter(category => category !== 'Todos')].map((c, i) => (
        <div key={c} style={{ padding: '3px 8px', borderRadius: radius * 2, fontSize: 9, fontWeight: 600, background: i === 0 ? acc : '#fff', color: i === 0 ? cfg.accentText : '#475569', border: '1px solid', borderColor: i === 0 ? acc : '#e2e8f0' }}>{c === 'Todos' ? c : storeCategoryLabel(c, categoryLabels)}</div>
      ))}
    </div>
  );

  const masVendidosEl = cfg.showMasVendidos !== false && selectedProducts.length >= (Array.isArray(cfg.featuredProductIds) ? 1 : 2) ? (
    <div style={{ padding: '6px 10px', background: bodyBg }}>
      <div style={{ fontSize: 12, fontWeight: 800, color: secTitleClr, marginBottom: 5 }}>{masVTitle}</div>
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${mode === 'mobile' ? 2 : 4}, minmax(0, 1fr))`, gap: 6 }}>
        {selectedProducts.map(item => (
          <div key={item.id} style={{ flex: 1, minWidth: 0, background: '#fff', border: '1px solid #e2e8f0', borderRadius: radius, overflow: 'hidden' }}>
            <div style={{ height: 80, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 9, background: '#f1f5f9' }}>{item.image ? <img src={item.image} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : 'Sin imagen'}</div>
            <div style={{ padding: '3px 4px 4px' }}>
              <div style={{ fontSize: 9, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{item.name}</div>
              <div style={{ fontSize: 10, fontWeight: 800, color: '#0f172a' }}>{gs(item.price)}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  ) : null;

  const productsEl = (
    <div style={{ padding: '6px 10px 10px', background: bodyBg }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
        <span style={{ fontSize: 12, fontWeight: 800, color: secTitleClr }}>Productos</span>
        <span style={{ fontSize: 9, color: '#64748b' }}>{productsLoading ? 'Cargando...' : productsError ? 'Error al cargar' : `${products.length} resultados`}</span>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${mode === 'mobile' ? 2 : 4}, minmax(0, 1fr))`, gap: 6 }}>
        {products.slice(0, 6).map(p => (
          <div key={p.id} style={{ background: '#fff', borderRadius: radius, border: '1px solid #e2e8f0', overflow: 'hidden', minWidth: 0 }}>
            <div style={{ height: 80, background: '#f1f5f9', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 9 }}>{p.image ? <img src={p.image} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : 'Sin imagen'}</div>
            <div style={{ padding: '4px 5px' }}>
              <div style={{ fontSize: 9, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{p.name}</div>
              <div style={{ fontSize: 10, fontWeight: 800, color: '#0f172a' }}>{gs(p.price)}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );

  const aboutEl = (cfg.showAbout !== false && cfg.aboutText) ? (
    <div style={{ padding: '8px 10px', background: bodyBg, borderBottom: '1px solid #e2e8f0' }}>
      <div style={{ fontSize: 12, fontWeight: 800, color: secTitleClr, marginBottom: 3 }}>Sobre la tienda</div>
      {cfg.aboutImage && (
        <img src={cfg.aboutImage} alt="" style={{ width: '100%', height: 32, objectFit: 'cover', borderRadius: 4, marginBottom: 4 }} />
      )}
      <div style={{ fontSize: 10, color: '#475569', lineHeight: 1.5 }}>{(cfg.aboutText ?? '').slice(0, 120)}{(cfg.aboutText ?? '').length > 120 ? '...' : ''}</div>
    </div>
  ) : null;

  const SECTION_ELS: Record<string, ReactNode> = {
    hero: heroEl, infoBar: infoBarEl, about: aboutEl, categories: catsEl,
    masVendidos: masVendidosEl, products: productsEl,
  };

  return (
    <div style={{ fontFamily: fontCss, background: '#f4f6fb', borderRadius: 12, overflow: 'hidden', border: '1px solid #e2e8f0', pointerEvents: 'none', userSelect: 'none', fontSize: '10px' }}>
      {/* ── Breadcrumb ── */}
      {cfg.showBreadcrumb !== false && (
        <div style={{ background: '#fff', padding: '4px 10px', display: 'flex', gap: 5, alignItems: 'center', borderBottom: '1px solid #e2e8f0' }}>
          <span style={{ fontSize: 7, color: '#3b82f6' }}>Catálogo</span>
          <span style={{ fontSize: 7, color: '#94a3b8' }}>›</span>
          <span style={{ fontSize: 7, color: '#64748b' }}>{cfg.storeName}</span>
        </div>
      )}
      {/* ── Sections in user-defined order ── */}
      {order.map(id => {
        const el = SECTION_ELS[id];
        if (!el) return null;
        const align = ((cfg.sectionAlignment ?? {})[id] ?? 'left') as 'left' | 'center' | 'right';
        return <div key={id} style={{ textAlign: align }}>{el}</div>;
      })}
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════
   EDITOR FIELD HELPERS
   ═══════════════════════════════════════════════════════════════ */
function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  const generatedId = useId();
  const directControl = isValidElement<{ id?: string }>(children)
    && typeof children.type === 'string'
    && ['input', 'textarea', 'select'].includes(children.type);
  const controlId = directControl && isValidElement<{ id?: string }>(children) ? (children.props.id ?? generatedId) : undefined;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <label className="vnd-label" htmlFor={controlId}>{label}</label>
      {hint && <span style={{ fontSize: '0.7rem', color: 'var(--vnd-text-muted)', marginTop: -2 }}>{hint}</span>}
      {directControl && isValidElement<{ id?: string }>(children) ? cloneElement(children, { id: controlId }) : children}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="vnd-card" style={{ marginBottom: 16 }}>
      <div className="vnd-card-header">
        <span className="vnd-card-title"><span className="vnd-card-title-dot" />{title}</span>
      </div>
      <div className="vnd-card-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {children}
      </div>
    </div>
  );
}

function Toggle({ enabled, onToggle, label }: { enabled: boolean; onToggle: () => void; label: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '9px 12px', background: 'var(--vnd-bg)', borderRadius: 10, border: '1px solid var(--vnd-border)', cursor: 'pointer' }} onClick={onToggle}>
      <button
        type="button"
        style={{ width: 38, height: 20, borderRadius: 10, border: 'none', cursor: 'pointer', background: enabled ? 'var(--vnd-accent)' : '#cbd5e1', position: 'relative', transition: 'background 0.2s', flexShrink: 0 }}
        role="switch"
        aria-label={label}
        aria-checked={enabled}
        onClick={e => { e.stopPropagation(); onToggle(); }}
      >
        <span style={{ position: 'absolute', top: 2, left: enabled ? 19 : 2, width: 16, height: 16, borderRadius: '50%', background: '#fff', transition: 'left 0.2s', boxShadow: '0 1px 3px rgba(0,0,0,0.2)' }} />
      </button>
      <span style={{ fontSize: '0.82rem', color: enabled ? 'var(--vnd-text)' : 'var(--vnd-text-muted)' }}>{label}</span>
      <span style={{ marginLeft: 'auto', fontSize: '0.7rem', fontWeight: 700, color: enabled ? '#16a34a' : '#94a3b8' }}>{enabled ? 'ON' : 'OFF'}</span>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════
   PAGE
   ═══════════════════════════════════════════════════════════════ */
export default function PlantillasPage() {
  const [cfg, setCfg]         = useState<StoreTemplateConfig>(DEFAULTS);
  const [saved, setSaved]     = useState(false);
  const [vendorId, setVendorId] = useState('');
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [configError, setConfigError] = useState('');
  const [loadRetry, setLoadRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [logoUploading, setLogoUploading] = useState(false);
  const [cropFile, setCropFile] = useState<{ file: File; kind: 'logo' | 'cover' } | null>(null);
  const [products, setProducts] = useState<DbProduct[]>([]);
  const [categoryLabels, setCategoryLabels] = useState<Record<string, string>>({});
  const [productsLoading, setProductsLoading] = useState(true);
  const [productsError, setProductsError] = useState(false);
  const [productsRetry, setProductsRetry] = useState(0);
  const [verified, setVerified] = useState(false);
  const [view, setView]       = useState<'gallery' | 'editor'>('editor');
  const [editorSection, setEditorSection] = useState<'identity' | 'cover' | 'design' | 'content' | 'publish'>('identity');
  const [previewMode, setPreviewMode] = useState<'mobile' | 'desktop'>('desktop');
  const [productQuery, setProductQuery] = useState('');
  const [hasChanges, setHasChanges] = useState(false);
  const [draftMessage, setDraftMessage] = useState('');
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [heroDragIdx, setHeroDragIdx] = useState<number | null>(null);
  const dirtyKeys = useRef(new Set<keyof StoreTemplateConfig>());
  const editVersion = useRef(0);
  const originalFont = useRef('');
  const discardInProgress = useRef(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoadingConfig(true);
      setConfigError('');
      try {
        const { data: { user }, error: authError } = await supabase.auth.getUser();
        if (authError || !user) throw new Error('Iniciá sesión para configurar tu tienda.');
        const { data, error } = await supabase.from('store_configs').select('config').eq('vendor_id', user.id).maybeSingle();
        if (error) throw new Error(`No se pudo cargar la configuración: ${error.message}`);
        if (!active) return;
        const stored = (data?.config ?? {}) as Partial<StoreTemplateConfig>;
        originalFont.current = stored.storeFont ?? '';
        dirtyKeys.current.clear();
        let draft: Partial<StoreTemplateConfig> = {};
        try {
          const raw = sessionStorage.getItem(draftKey(user.id));
          if (raw) {
            const restored = restoreStoreDraft<StoreTemplateConfig>(raw, TEMPLATE_KEYS);
            draft = restored.values;
            restored.keys.forEach(key => dirtyKeys.current.add(key));
            if (restored.keys.length > 0) {
              editVersion.current += 1;
              setHasChanges(true);
              setDraftMessage('Recuperamos un borrador de esta pestaña. Revisalo y guardá los cambios para publicarlos.');
            }
          }
        } catch (error) {
          console.error('No se pudo recuperar el borrador de la tienda:', error);
          setDraftMessage('No se pudo recuperar el borrador local. Revisá tu configuración antes de guardar.');
        }
        const merged = { ...stored, ...draft };
        setCfg(normalizeConfig(merged, user.id));
        setVendorId(user.id);
      } catch (error) {
        if (active) setConfigError(error instanceof Error ? error.message : 'No se pudo cargar la configuración.');
      } finally {
        if (active) setLoadingConfig(false);
      }
    };
    load();
    return () => { active = false; };
  }, [loadRetry]);

  useEffect(() => {
    if (!vendorId || !hasChanges) return;
    try {
      sessionStorage.setItem(draftKey(vendorId), serializeStoreDraft(cfg, dirtyKeys.current));
    } catch (error) {
      console.error('No se pudo guardar el borrador local:', error);
      setDraftMessage('No se pudo guardar el borrador en esta pestaña. Guardá los cambios antes de salir.');
    }
  }, [cfg, hasChanges, vendorId]);

  useEffect(() => {
    if (!hasChanges && !logoUploading && !cropFile) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    const confirmNavigation = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const logout = event.target instanceof Element ? event.target.closest('.vnd-logout-btn') : null;
      if (logout) {
        if (!window.confirm('Tenés cambios sin guardar. ¿Querés cerrar sesión de todas formas?')) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(link instanceof HTMLAnchorElement) || link.hasAttribute('download') || (link.target && link.target !== '_self')) return;
      const destination = new URL(link.href, window.location.href);
      if (!['http:', 'https:'].includes(destination.protocol)) return;
      if (destination.origin === window.location.origin && destination.pathname === window.location.pathname && destination.search === window.location.search) return;
      if (!window.confirm('Tenés cambios sin guardar. ¿Querés salir de todas formas?')) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('beforeunload', beforeUnload);
    document.addEventListener('click', confirmNavigation, true);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      document.removeEventListener('click', confirmNavigation, true);
    };
  }, [hasChanges, logoUploading, cropFile]);

  useEffect(() => {
    if (!vendorId) return;
    const controller = new AbortController();
    setProductsLoading(true);
    setProductsError(false);
    loadStoreProducts(vendorId, controller.signal).then(result => {
      if (!controller.signal.aborted) {
        setProducts(result.products);
        setCategoryLabels(result.categoryLabels);
      }
    }).catch(error => {
      if (!controller.signal.aborted) {
        console.error('Error al cargar productos de la tienda:', error);
        setProductsError(true);
      }
    }).finally(() => {
      if (!controller.signal.aborted) setProductsLoading(false);
    });
    return () => controller.abort();
  }, [vendorId, productsRetry]);

  useEffect(() => {
    if (!vendorId) return;
    const controller = new AbortController();
    setVerified(false);
    fetch(`/api/tienda/vendor-verification?vendor_id=${encodeURIComponent(vendorId)}`, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error('No se pudo consultar la verificación.');
        const data = await response.json();
        if (!controller.signal.aborted) setVerified(data.blocked === false);
      })
      .catch(error => {
        if (!controller.signal.aborted) console.error('Error al consultar la verificación de la tienda:', error);
      });
    return () => controller.abort();
  }, [vendorId]);

  useEffect(() => {
    const font = STORE_FONT_OPTIONS.find(f => f.value === (cfg.storeFont ?? ''));
    if (!font?.url) return;
    const existing = document.getElementById('store-font-link');
    if (existing) (existing as HTMLLinkElement).href = font.url;
    else {
      const link = document.createElement('link');
      link.id = 'store-font-link';
      link.rel = 'stylesheet';
      link.href = font.url;
      document.head.appendChild(link);
    }
  }, [cfg.storeFont]);

  function update<K extends keyof StoreTemplateConfig>(key: K, value: StoreTemplateConfig[K]) {
    dirtyKeys.current.add(key);
    editVersion.current += 1;
    setHasChanges(true);
    setSaved(false);
    setCfg(prev => ({ ...prev, [key]: value }));
  }

  function applyPalette(p: typeof PALETTES[0]) {
    (['heroGrad1', 'heroGrad2', 'accentColor', 'accentText'] as const).forEach(key => dirtyKeys.current.add(key));
    editVersion.current += 1;
    setHasChanges(true);
    setSaved(false);
    setCfg(prev => ({ ...prev, heroGrad1: p.grad1, heroGrad2: p.grad2, accentColor: p.accent, accentText: p.text }));
  }

  async function handleSave() {
    if (!vendorId || saving || logoUploading || discardInProgress.current) return;
    setSaving(true);
    const dirtyAtStart = new Set(dirtyKeys.current);
    const versionAtStart = editVersion.current;
    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError || user?.id !== vendorId) throw new Error('La sesión cambió. Volvé a iniciar sesión antes de guardar.');
      const { data, error: loadError } = await supabase.from('store_configs').select('config').eq('vendor_id', vendorId).maybeSingle();
      if (loadError) throw new Error(`No se pudo recuperar la configuración actual: ${loadError.message}`);
      const current = (data?.config ?? {}) as Record<string, unknown>;
      const keysToSave = TEMPLATE_KEYS.filter(key => dirtyAtStart.has(key) || !Object.prototype.hasOwnProperty.call(current, key));
      const cfgForDb = { ...mergeStoreTemplate(current, cfg, keysToSave), storeSlug: vendorId };
      const { error } = await supabase.from('store_configs').upsert({
        vendor_id: vendorId,
        config: cfgForDb,
        updated_at: new Date().toISOString(),
      });
      if (error) throw new Error(`Error al guardar en la nube: ${error.message}`);
      if (editVersion.current === versionAtStart) keysToSave.forEach(key => dirtyKeys.current.delete(key));
      try {
        localStorage.setItem('tukimarket_template_mi-tienda', JSON.stringify(cfgForDb));
        localStorage.setItem(`tukimarket_config_${vendorId}`, JSON.stringify(cfgForDb));
      } catch {
        alert('La tienda se guardó en la nube, pero no se pudo actualizar la copia local.');
      }
      if (editVersion.current === versionAtStart) {
        setHasChanges(false);
        try {
          sessionStorage.removeItem(draftKey(vendorId));
          setDraftMessage('');
        } catch (error) {
          console.error('No se pudo limpiar el borrador local:', error);
          setDraftMessage('Los cambios se guardaron, pero no se pudo eliminar el borrador local.');
        }
        setSaved(true);
        setTimeout(() => setSaved(false), 2500);
      } else {
        alert('Se guardaron los cambios anteriores. Guardá nuevamente las ediciones más recientes.');
      }
    } catch (e) {
      alert('Error al guardar: ' + (e instanceof Error ? e.message : 'Error desconocido'));
    } finally {
      setSaving(false);
    }
  }

  async function handleDiscard() {
    if (!hasChanges || saving || logoUploading || discardInProgress.current || !window.confirm('Se descartarán todos los cambios sin guardar. ¿Continuar?')) return;
    discardInProgress.current = true;
    setDiscarding(true);
    const versionAtStart = editVersion.current;
    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError || user?.id !== vendorId) throw new Error('La sesión cambió. Volvé a iniciar sesión.');
      const { data, error } = await supabase.from('store_configs').select('config').eq('vendor_id', vendorId).maybeSingle();
      if (error) throw new Error(`No se pudo recuperar la configuración: ${error.message}`);
      if (editVersion.current !== versionAtStart) throw new Error('Hubo nuevas ediciones. Revisalas antes de descartar.');
      sessionStorage.removeItem(draftKey(vendorId));
      const stored = (data?.config ?? {}) as Partial<StoreTemplateConfig>;
      originalFont.current = stored.storeFont ?? '';
      dirtyKeys.current.clear();
      editVersion.current += 1;
      setCfg(normalizeConfig(stored, vendorId));
      setHasChanges(false);
      setDraftMessage('');
      setSaved(false);
    } catch (error) {
      alert('No se pudieron descartar los cambios: ' + (error instanceof Error ? error.message : 'Error desconocido'));
    } finally {
      discardInProgress.current = false;
      setDiscarding(false);
    }
  }

  function chooseImage(file: File | undefined, kind: 'logo' | 'cover') {
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      alert('Seleccioná una imagen JPG, PNG o WebP.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      alert('La imagen original debe pesar como máximo 5 MB.');
      return;
    }
    setCropFile({ file, kind });
  }

  async function applyImage(blob: Blob, kind: 'logo' | 'cover') {
    setLogoUploading(true);
    try {
      if (kind === 'logo') {
        const { data: { user }, error: authError } = await supabase.auth.getUser();
        if (authError || user?.id !== vendorId) throw new Error('La sesión cambió. Volvé a iniciar sesión.');
        const path = `${user.id}/store-logo-${Date.now()}-${Math.random().toString(36).slice(2)}.png`;
        const { data, error } = await supabase.storage.from('product-images').upload(path, blob, { contentType: 'image/png', cacheControl: '3600', upsert: false });
        if (error || !data) throw new Error(error?.message ?? 'No se pudo subir el logo.');
        const { data: { publicUrl } } = supabase.storage.from('product-images').getPublicUrl(data.path);
        update('logoImage', publicUrl);
      } else {
        const result = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('No se pudo leer la portada.'));
          reader.onerror = () => reject(new Error('No se pudo leer la portada.'));
          reader.readAsDataURL(blob);
        });
        update('heroCoverImage', result);
      }
    } finally {
      setLogoUploading(false);
    }
  }

  function moveHeroBlock(idx: number, dir: -1 | 1) {
    const order = [...(cfg.heroBlockOrder ?? DEFAULT_HERO_BLOCK_ORDER)];
    const newIdx = idx + dir;
    if (newIdx < 0 || newIdx >= order.length) return;
    [order[idx], order[newIdx]] = [order[newIdx], order[idx]];
    update('heroBlockOrder', order);
  }
  function moveSection(idx: number, dir: -1 | 1) {
    const order = storeSectionOrder(cfg.sectionOrder);
    const next = idx + dir;
    if (next < 0 || next >= order.length) return;
    [order[idx], order[next]] = [order[next], order[idx]];
    update('sectionOrder', order);
  }
  function setHeroBlockAlign(id: string, align: 'left' | 'center' | 'right') {
    update('heroBlockAlignment', { ...(cfg.heroBlockAlignment ?? {}), [id]: align });
  }

  const storeUrl = `/tienda/${vendorId}`;
  const shareUrl = typeof window !== 'undefined' ? `${window.location.origin}${storeUrl}` : storeUrl;
  const previewProps = { cfg, products, categoryLabels, productsLoading, productsError, verified };
  const previewCfg = {
    ...DEFAULTS,
    ...mergeStoreTemplate({}, cfg, TEMPLATE_KEYS),
    pickupCity: cfg.showStoreLocation ? cfg.pickupCity : undefined,
    openFrom: cfg.showBusinessHours ? cfg.openFrom : undefined,
    openTo: cfg.showBusinessHours ? cfg.openTo : undefined,
    openDays: cfg.showBusinessHours ? cfg.openDays : undefined,
  };
  const selectedIds = Array.isArray(cfg.featuredProductIds) ? cfg.featuredProductIds : [];
  const contrastChecks = [
    { name: 'texto sobre el color de acento', ratio: contrastRatio(cfg.accentText, cfg.accentColor) },
    ...[cfg.heroGrad1, cfg.heroGrad2].flatMap(color => [
      { name: 'título de portada sobre el degradado', ratio: contrastRatio(cfg.heroTitleColor ?? '#ffffff', color) },
      { name: 'descripción de portada sobre el degradado', ratio: contrastRatio(cfg.heroDescColor ?? '#94a3b8', color) },
    ]),
    { name: 'títulos de sección sobre el fondo', ratio: contrastRatio(cfg.sectionTitleColor ?? '#0f172a', cfg.bodyBg ?? '#f8fafc') },
  ];
  const contrastWarnings = [...new Set(contrastChecks.filter(check => check.ratio === null || check.ratio < 4.5).map(check => check.name))];

  if (loadingConfig) return <div>Cargando la configuración de tu tienda...</div>;
  if (configError) return <div role="alert">{configError} <button type="button" className="vnd-btn vnd-btn-secondary" onClick={() => setLoadRetry(value => value + 1)}>Reintentar</button></div>;

  /* ══ GALLERY VIEW ══════════════════════════════════════════ */
  if (view === 'gallery') {
    return (
      <div className="vnd-store-editor">
        {/* Template grid */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 24 }}>

          {/* ── Plantilla 1: Mi Store ── */}
          <div style={{
            borderRadius: 18, overflow: 'hidden', background: 'var(--vnd-bg-elevated)',
            border: '1.5px solid var(--vnd-accent)', boxShadow: '0 0 0 4px rgba(245,197,24,0.12)',
          }}>
            {/* Colored top bar */}
            <div style={{ background: 'linear-gradient(90deg, #F5C518 0%, #f0b000 100%)', padding: '10px 18px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ width: 9, height: 9, borderRadius: '50%', background: '#16a34a', display: 'inline-block', boxShadow: '0 0 0 3px rgba(22,163,74,0.35)' }} />
                <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#0b1220', textTransform: 'uppercase', letterSpacing: '0.07em' }}>Activa</span>
              </div>
              <span style={{ fontSize: '0.78rem', fontWeight: 700, color: 'rgba(11,18,32,0.65)' }}>Mi Store</span>
            </div>

            {/* Preview thumbnail */}
            <div style={{ padding: '14px 14px 0' }}>
              <MiniPreview {...previewProps} />
            </div>

            {/* Feature pills */}
            <div style={{ padding: '12px 18px 0', display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {['Portada', 'Buscador', 'Categorías', 'Productos recientes', 'WhatsApp'].map(f => (
                <span key={f} style={{ background: 'var(--vnd-bg)', border: '1px solid var(--vnd-border)', borderRadius: 20, fontSize: '0.68rem', fontWeight: 600, color: 'var(--vnd-text)', padding: '2px 9px' }}>{f}</span>
              ))}
            </div>

            {/* Buttons */}
            <div style={{ padding: '12px 18px 18px', display: 'flex', gap: 10 }}>
              <button
                className="vnd-btn vnd-btn-primary"
                style={{ flex: 1 }}
                onClick={() => setView('editor')}
              >
                ✏️ Personalizar
              </button>
              <a
                href={storeUrl}
                target="_blank"
                rel="noreferrer"
                className="vnd-btn vnd-btn-secondary"
                style={{ textDecoration: 'none', whiteSpace: 'nowrap' }}
              >
                👁️ Ver tienda
              </a>
            </div>
          </div>

          {/* ── Próximamente ── */}
          {['Catálogo Minimalista', 'Tienda Premium', 'Boutique'].map(name => (
            <div key={name} style={{ borderRadius: 18, overflow: 'hidden', background: 'var(--vnd-bg-elevated)', border: '1.5px solid var(--vnd-border)', opacity: 0.5, pointerEvents: 'none' }}>
              <div style={{ height: 200, background: 'var(--vnd-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 10, borderBottom: '1px solid var(--vnd-border)' }}>
                <span style={{ fontSize: '2.5rem' }}>🔒</span>
                <span style={{ fontSize: '0.78rem', color: 'var(--vnd-text-muted)', fontWeight: 600 }}>Próximamente</span>
              </div>
              <div style={{ padding: '14px 18px 18px' }}>
                <span style={{ fontSize: '0.95rem', fontWeight: 700, color: 'var(--vnd-text)' }}>{name}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  /* ══ EDITOR VIEW ════════════════════════════════════════════ */
  return (
    <div className="vnd-store-editor">
      {/* ── Page header ── */}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 24, flexWrap: 'wrap', gap: 12 }}>
        <div>
          <button
            type="button"
            onClick={() => setView('gallery')}
            style={{ background: 'none', border: 'none', color: 'var(--vnd-text-muted)', cursor: 'pointer', fontSize: '0.82rem', padding: 0, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 4 }}
          >
            ← Plantillas
          </button>
          <h1 className="vnd-store-editor-title">Diseñá tu tienda</h1>
          <p className="vnd-store-editor-subtitle">Personalizá tu presentación y revisá los cambios antes de guardarlos.</p>
        </div>
        <div className="vnd-store-editor-actions">
          <a href={storeUrl} target="_blank" rel="noreferrer" className="vnd-btn vnd-btn-secondary" style={{ textDecoration: 'none' }}>
            Ver tienda guardada
          </a>
          <button className="vnd-btn vnd-btn-primary" onClick={handleSave} disabled={saved || saving || logoUploading || discarding}>
            {saving ? 'Guardando...' : saved ? 'Guardado' : 'Guardar cambios'}
          </button>
          <button type="button" className="vnd-btn vnd-btn-secondary" onClick={handleDiscard} disabled={!hasChanges || saving || logoUploading || discarding}>Descartar cambios</button>
        </div>
      </div>

      <div className={`vnd-store-save-status${hasChanges ? ' is-dirty' : ''}`} role="status" aria-live="polite">
        {logoUploading ? 'Procesando la imagen. Esperá antes de guardar.' : saving ? 'Guardando cambios...' : hasChanges ? 'Tenés cambios sin guardar. La tienda pública todavía no los muestra.' : 'No hay cambios pendientes.'}
      </div>
      {draftMessage && <p className="vnd-store-draft-message" role="status">{draftMessage}</p>}
      {saved && (
        <div style={{ background: '#16a34a22', border: '1px solid #4ade80', borderRadius: 10, padding: '10px 16px', marginBottom: 16, color: '#4ade80', fontSize: '0.85rem' }}>
          ✅ Cambios guardados. Compartí este link con tus clientes:
          <a href={storeUrl} target="_blank" rel="noreferrer" style={{ color: '#4ade80', fontWeight: 700, marginLeft: 8 }}>
            {shareUrl}
          </a>
        </div>
      )}

      <div className="vnd-store-editor-layout">

        {/* ══ LEFT: EDITOR ══════════════════════════════════════ */}
        <div>
          <nav className="vnd-store-editor-nav" aria-label="Secciones del editor de tienda">
            {EDITOR_SECTIONS.map(section => (
              <button key={section.id} type="button" className={editorSection === section.id ? 'is-active' : ''} aria-pressed={editorSection === section.id} onClick={() => setEditorSection(section.id)}>
                {section.label}
              </button>
            ))}
          </nav>
          <p className="vnd-store-section-description">{EDITOR_SECTIONS.find(section => section.id === editorSection)?.description}</p>
          <a className="vnd-store-preview-jump" href="#vista-previa-tienda">Ver vista previa</a>

          {/* Identidad */}
          <div hidden={editorSection !== 'identity'}>
          <Section title="Identidad del negocio">
            <Field label="Nombre de la tienda">
              <input className="vnd-input" value={cfg.storeName} onChange={e => update('storeName', e.target.value)} maxLength={60} />
            </Field>
            <Field label="Logo de la tienda" hint="Recomendado: imagen cuadrada de 512 × 512 px o más. JPG, PNG o WebP, hasta 5 MB.">
              <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <div style={{ width: 56, height: 56, borderRadius: 12, background: 'var(--vnd-bg)', border: '2px dashed var(--vnd-border)', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', flexShrink: 0 }}>
                  {cfg.logoImage
                    ? <img src={cfg.logoImage} alt="Logo" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    : <span style={{ fontSize: '1.8rem' }}>{cfg.logoEmoji || '🏪'}</span>}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minWidth: 0 }}>
                  <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, cursor: 'pointer', padding: '7px 10px', background: 'var(--vnd-bg)', border: '1px solid var(--vnd-border)', borderRadius: 8, fontSize: '0.78rem', fontWeight: 600, color: 'var(--vnd-text)' }}>
                    {logoUploading ? 'Subiendo imagen...' : 'Subir imagen'}
                    <input type="file" accept="image/jpeg,image/png,image/webp" disabled={logoUploading} style={{ display: 'none' }}
                      onChange={e => {
                        const input = e.currentTarget;
                        chooseImage(input.files?.[0], 'logo');
                        input.value = '';
                      }}
                    />
                  </label>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input className="vnd-input" value={cfg.logoEmoji} onChange={e => update('logoEmoji', e.target.value)} maxLength={4} style={{ width: 50, fontSize: '1.3rem', textAlign: 'center', flexShrink: 0 }} placeholder="🏪" title="Emoji si no hay imagen" />
                    {cfg.logoImage && (
                      <button type="button" onClick={() => update('logoImage', undefined)} style={{ flex: 1, padding: '6px', background: 'none', border: '1px solid #ef444430', borderRadius: 8, color: '#ef4444', fontSize: '0.72rem', cursor: 'pointer' }}>
                        × Quitar imagen
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </Field>
            <Field label="WhatsApp">
              <input className="vnd-input" value={cfg.whatsapp} onChange={e => update('whatsapp', e.target.value)} placeholder="0981000000" maxLength={20} />
            </Field>
            <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--vnd-text-secondary)' }}>El WhatsApp se muestra solo si el botón está activado y el número es válido.</p>
            <Toggle enabled={cfg.showStoreLocation === true} onToggle={() => update('showStoreLocation', cfg.showStoreLocation !== true)} label="Mostrar ciudad de recogida" />
            <Toggle enabled={cfg.showBusinessHours === true} onToggle={() => update('showBusinessHours', cfg.showBusinessHours !== true)} label="Mostrar horario de atención" />
            <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--vnd-text-secondary)' }}>Se usan los datos guardados en <Link href="/vendedor/configuracion">Configuración</Link> y deben estar completos. La dirección y la referencia de recogida no se publican. Activá también la barra de información en Contenido.</p>
            <Field label="Enlace público" hint="Este enlace identifica tu tienda y funciona en otros dispositivos.">
              <span style={{ fontSize: '0.8rem', wordBreak: 'break-all' }}>{shareUrl}</span>
            </Field>
          </Section>
          </div>

          {/* Hero */}
          <div hidden={editorSection !== 'cover'}>
          <Section title="Portada">
            {/* ── Orden y alineación de bloques del hero ── */}
            <details className="vnd-store-advanced">
              <summary>Opciones avanzadas de orden y alineación</summary>
            <div style={{ borderBottom: '1px solid var(--vnd-border)', paddingBottom: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <p style={{ fontSize: '0.76rem', color: 'var(--vnd-text-muted)', margin: 0 }}>⠿ Arrastrar · ▲▼ Mover · ◄●► Alinear elementos del hero</p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {(cfg.heroBlockOrder ?? DEFAULT_HERO_BLOCK_ORDER).map((id, idx) => {
                  const hbo2 = cfg.heroBlockOrder ?? DEFAULT_HERO_BLOCK_ORDER;
                  const align = ((cfg.heroBlockAlignment ?? {})[id] ?? 'left') as 'left' | 'center' | 'right';
                  return (
                    <div
                      key={id}
                      draggable
                      onDragStart={() => setHeroDragIdx(idx)}
                      onDragOver={e => e.preventDefault()}
                      onDrop={() => {
                        if (heroDragIdx === null || heroDragIdx === idx) { setHeroDragIdx(null); return; }
                        const newOrder = [...(cfg.heroBlockOrder ?? DEFAULT_HERO_BLOCK_ORDER)];
                        const [moved] = newOrder.splice(heroDragIdx, 1);
                        newOrder.splice(idx, 0, moved);
                        update('heroBlockOrder', newOrder);
                        setHeroDragIdx(null);
                      }}
                      onDragEnd={() => setHeroDragIdx(null)}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 6, padding: '7px 10px',
                        borderRadius: 10, cursor: 'grab', userSelect: 'none',
                        background: heroDragIdx === idx ? 'rgba(245,197,24,0.12)' : 'var(--vnd-bg)',
                        border: `1px solid ${heroDragIdx === idx ? 'var(--vnd-accent)' : 'var(--vnd-border)'}`,
                        transition: 'background 0.15s, border-color 0.15s',
                        opacity: heroDragIdx !== null && heroDragIdx !== idx ? 0.55 : 1,
                      }}
                    >
                      <span style={{ color: 'var(--vnd-text-muted)', fontSize: '1rem', lineHeight: 1, flexShrink: 0 }}>⠿</span>
                      <span style={{ fontSize: '0.78rem', color: 'var(--vnd-text)', flex: 1 }}>{HERO_BLOCK_LABELS[id]}</span>
                      <span style={{ fontSize: '0.62rem', fontWeight: 700, color: 'var(--vnd-text-muted)', background: 'var(--vnd-bg-elevated)', borderRadius: 5, padding: '1px 5px', flexShrink: 0 }}>#{idx + 1}</span>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 1, flexShrink: 0 }}>
                        <button type="button" onClick={e => { e.stopPropagation(); moveHeroBlock(idx, -1); }} disabled={idx === 0}
                          style={{ width: 20, height: 17, border: '1px solid var(--vnd-border)', borderRadius: 4, background: 'none', cursor: idx === 0 ? 'not-allowed' : 'pointer', color: 'var(--vnd-text)', fontSize: '0.55rem', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, opacity: idx === 0 ? 0.3 : 1 }}>▲</button>
                        <button type="button" onClick={e => { e.stopPropagation(); moveHeroBlock(idx, 1); }} disabled={idx === hbo2.length - 1}
                          style={{ width: 20, height: 17, border: '1px solid var(--vnd-border)', borderRadius: 4, background: 'none', cursor: idx === hbo2.length - 1 ? 'not-allowed' : 'pointer', color: 'var(--vnd-text)', fontSize: '0.55rem', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, opacity: idx === hbo2.length - 1 ? 0.3 : 1 }}>▼</button>
                      </div>
                      <div style={{ display: 'flex', gap: 2, flexShrink: 0 }}>
                        {(['left', 'center', 'right'] as const).map(a => (
                          <button key={a} type="button" onClick={e => { e.stopPropagation(); setHeroBlockAlign(id, a); }}
                            title={a === 'left' ? 'Izquierda' : a === 'center' ? 'Centro' : 'Derecha'}
                            style={{ width: 22, height: 22, borderRadius: 4, border: `1px solid ${align === a ? 'var(--vnd-accent)' : 'var(--vnd-border)'}`, background: align === a ? 'var(--vnd-accent)' : 'none', color: align === a ? '#0b1220' : 'var(--vnd-text-muted)', cursor: 'pointer', fontSize: '0.65rem', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0 }}>
                            {a === 'left' ? '◀' : a === 'center' ? '●' : '▶'}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            </details>
            <Toggle enabled={cfg.showStoreChip !== false} onToggle={() => update('showStoreChip', cfg.showStoreChip === false)} label='Chip "Mi Tienda" en portada' />
            <Field label="Título principal" hint="Presioná Enter para agregar un salto de línea.">
              <textarea
                className="vnd-input"
                value={cfg.heroTagline}
                onChange={e => update('heroTagline', e.target.value)}
                rows={2}
                style={{ resize: 'vertical', fontFamily: 'inherit' }}
                maxLength={100}
              />
            </Field>
            <Field label="Descripción">
              <textarea
                className="vnd-input"
                value={cfg.heroDescription}
                onChange={e => update('heroDescription', e.target.value)}
                rows={3}
                style={{ resize: 'vertical', fontFamily: 'inherit' }}
                maxLength={220}
              />
            </Field>
            <Field label="Imagen de fondo del hero" hint="Recomendado: 1600 × 600 px o más. JPG, PNG o WebP, hasta 5 MB; portada procesada hasta 1 MB.">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {cfg.heroCoverImage && (
                  <div style={{ position: 'relative', borderRadius: 10, overflow: 'hidden', height: 80 }}>
                    <img src={cfg.heroCoverImage} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    <button
                      type="button"
                      onClick={() => update('heroCoverImage', undefined)}
                      style={{ position: 'absolute', top: 6, right: 6, background: 'rgba(0,0,0,0.6)', border: 'none', borderRadius: 6, color: '#fff', fontSize: '0.7rem', cursor: 'pointer', padding: '3px 7px' }}
                    >× Quitar</button>
                  </div>
                )}
                <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, cursor: 'pointer', padding: '10px', background: 'var(--vnd-bg)', border: '2px dashed var(--vnd-border)', borderRadius: 10, fontSize: '0.78rem', fontWeight: 600, color: 'var(--vnd-text-muted)' }}>
                  🖼️ {cfg.heroCoverImage ? 'Cambiar imagen de fondo' : 'Subir imagen de fondo'}
                  <input type="file" accept="image/jpeg,image/png,image/webp" disabled={logoUploading} style={{ display: 'none' }}
                    onChange={e => {
                      const input = e.currentTarget;
                      chooseImage(input.files?.[0], 'cover');
                      input.value = '';
                    }}
                  />
                </label>
              </div>
            </Field>
            <p style={{ fontSize: '0.76rem', color: 'var(--vnd-text-muted)', margin: 0 }}>La cantidad de productos se calcula automáticamente a partir de los publicados.</p>

            {/* Robot toggle */}
            <Toggle
              enabled={cfg.robotEnabled}
              onToggle={() => update('robotEnabled', !cfg.robotEnabled)}
              label="🤖 Robot Negociador en portada"
            />
            <div style={{ opacity: cfg.robotEnabled ? 1 : 0.45, pointerEvents: cfg.robotEnabled ? 'auto' : 'none' }}>
              <Field label="Etiqueta del Robot">
                <input className="vnd-input" value={cfg.robotLabel ?? 'Robot Negociador'} onChange={e => update('robotLabel', e.target.value)} placeholder="Robot Negociador" maxLength={30} />
              </Field>
            </div>
            <Field label="Buscador — placeholder" hint="Texto que aparece en el campo de búsqueda del hero">
              <input className="vnd-input" value={cfg.heroSearchPlaceholder ?? ''} onChange={e => update('heroSearchPlaceholder', e.target.value)} placeholder="Buscar productos..." maxLength={60} />
            </Field>

            {/* Sobre la tienda — dentro del hero */}
            <div style={{ borderTop: '1px solid var(--vnd-border)', paddingTop: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <Toggle
                enabled={cfg.showAbout !== false}
                onToggle={() => update('showAbout', cfg.showAbout !== false ? false : true)}
                label="📖 Sobre la tienda"
              />
              <div style={{ opacity: cfg.showAbout === false ? 0.45 : 1, pointerEvents: cfg.showAbout === false ? 'none' : 'auto' }}>
                <Field label="Descripción de tu negocio" hint="Hasta 400 caracteres">
                  <textarea
                    className="vnd-input"
                    value={cfg.aboutText ?? ''}
                    onChange={e => update('aboutText', e.target.value)}
                    rows={4}
                    style={{ resize: 'vertical', fontFamily: 'inherit' }}
                    maxLength={400}
                    placeholder="Contá quiénes son, cuánto tiempo llevan en el mercado, qué los hace especiales..."
                  />
                </Field>
              </div>
            </div>
          </Section>
          </div>

          {/* Secciones */}
          <div hidden={editorSection !== 'content'}>
          <Section title="Secciones de tu tienda">
            {/* Sección reorder — drag */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {(cfg.sectionOrder ?? DEFAULT_SECTION_ORDER).map((id, idx) => {
                return (
                  <div
                    key={id}
                    draggable
                    onDragStart={() => setDragIdx(idx)}
                    onDragOver={e => e.preventDefault()}
                    onDrop={() => {
                      if (dragIdx === null || dragIdx === idx) { setDragIdx(null); return; }
                      const newOrder = [...(cfg.sectionOrder ?? DEFAULT_SECTION_ORDER)];
                      const [moved] = newOrder.splice(dragIdx, 1);
                      newOrder.splice(idx, 0, moved);
                      update('sectionOrder', newOrder);
                      setDragIdx(null);
                    }}
                    onDragEnd={() => setDragIdx(null)}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 6, padding: '7px 10px',
                      borderRadius: 10, cursor: 'grab', userSelect: 'none',
                      background: dragIdx === idx ? 'rgba(245,197,24,0.12)' : 'var(--vnd-bg)',
                      border: `1px solid ${dragIdx === idx ? 'var(--vnd-accent)' : 'var(--vnd-border)'}`,
                      transition: 'background 0.15s, border-color 0.15s',
                      opacity: dragIdx !== null && dragIdx !== idx ? 0.55 : 1,
                    }}
                  >
                    <span style={{ color: 'var(--vnd-text-muted)', fontSize: '1rem', lineHeight: 1, flexShrink: 0 }}>⠿</span>
                    <span style={{ fontSize: '0.78rem', color: 'var(--vnd-text)', flex: 1 }}>{SECTION_LABELS[id]}</span>
                    <span style={{ fontSize: '0.62rem', fontWeight: 700, color: 'var(--vnd-text-muted)', background: 'var(--vnd-bg-elevated)', borderRadius: 5, padding: '1px 5px', flexShrink: 0 }}>#{idx + 1}</span>
                    <button type="button" className="vnd-btn vnd-btn-secondary vnd-btn-sm" aria-label={`Subir ${SECTION_LABELS[id]}`} disabled={idx === 0} onClick={() => moveSection(idx, -1)}>↑</button>
                    <button type="button" className="vnd-btn vnd-btn-secondary vnd-btn-sm" aria-label={`Bajar ${SECTION_LABELS[id]}`} disabled={idx === storeSectionOrder(cfg.sectionOrder).length - 1} onClick={() => moveSection(idx, 1)}>↓</button>
                  </div>
                );
              })}
            </div>

            <div style={{ height: 1, background: 'var(--vnd-border)' }} />

            <Toggle enabled={cfg.showHeroSearch !== false} onToggle={() => update('showHeroSearch', cfg.showHeroSearch === false)} label="🔍 Buscador en portada" />
            <Toggle enabled={cfg.showStats !== false} onToggle={() => update('showStats', cfg.showStats === false)} label="📊 Estadísticas en portada" />
            <Toggle enabled={cfg.showWhatsApp !== false} onToggle={() => update('showWhatsApp', cfg.showWhatsApp === false)} label="💬 Botón WhatsApp" />
            <Toggle enabled={cfg.showInfoBar !== false} onToggle={() => update('showInfoBar', cfg.showInfoBar === false)} label="Barra de información y verificación" />
            <Toggle enabled={cfg.showMasVendidos !== false} onToggle={() => update('showMasVendidos', cfg.showMasVendidos === false)} label="Sección de productos seleccionados o recientes" />
            <div style={{ opacity: cfg.showMasVendidos === false ? 0.45 : 1, pointerEvents: cfg.showMasVendidos === false ? 'none' : 'auto' }}>
              <Field label="Título de la sección" hint="No representa un ranking de ventas.">
                <input className="vnd-input" value={cfg.masVendidosTitle ?? ''} onChange={e => update('masVendidosTitle', e.target.value)} placeholder="Productos recientes" maxLength={40} />
              </Field>
            </div>
            <Toggle enabled={cfg.showBreadcrumb !== false} onToggle={() => update('showBreadcrumb', cfg.showBreadcrumb === false)} label="🗺️ Miga de pan (Catálogo › Mi Tienda)" />
          </Section>
          <Section title="Productos destacados">
            <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--vnd-text-secondary)' }}>Elegí hasta cuatro productos publicados y su orden, o mostrá los más recientes automáticamente.</p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="vnd-btn vnd-btn-secondary vnd-btn-sm" aria-pressed={!Array.isArray(cfg.featuredProductIds)} onClick={() => {
                if (selectedIds.length && !window.confirm('Se quitará la selección manual. ¿Usar productos recientes?')) return;
                update('featuredProductIds', undefined);
              }}>Recientes automáticos</button>
              <button type="button" className="vnd-btn vnd-btn-secondary vnd-btn-sm" aria-pressed={Array.isArray(cfg.featuredProductIds)} onClick={() => { if (!Array.isArray(cfg.featuredProductIds)) update('featuredProductIds', []); }}>Selección manual</button>
            </div>
            {Array.isArray(cfg.featuredProductIds) && (
              <>
                <p style={{ margin: 0, fontSize: '0.78rem' }}>{selectedIds.length}/4 seleccionados. Los productos no publicados se ocultan hasta que vuelvan a estar disponibles.</p>
                {selectedIds.map((id, index) => {
                  const product = products.find(item => item.id === id);
                  return <div key={id} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ flex: 1 }}>{index + 1}. {product?.name ?? (productsLoading ? 'Cargando...' : productsError ? 'No se pudo verificar el producto' : 'Producto no disponible')}</span>
                    <button type="button" className="vnd-btn vnd-btn-secondary vnd-btn-sm" aria-label={`Subir ${product?.name ?? 'producto'}`} disabled={index === 0} onClick={() => { const next = [...selectedIds]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; update('featuredProductIds', next); }}>↑</button>
                    <button type="button" className="vnd-btn vnd-btn-secondary vnd-btn-sm" aria-label={`Bajar ${product?.name ?? 'producto'}`} disabled={index === selectedIds.length - 1} onClick={() => { const next = [...selectedIds]; [next[index + 1], next[index]] = [next[index], next[index + 1]]; update('featuredProductIds', next); }}>↓</button>
                    <button type="button" className="vnd-btn vnd-btn-secondary vnd-btn-sm" onClick={() => update('featuredProductIds', selectedIds.filter(item => item !== id))}>Quitar</button>
                  </div>;
                })}
                <Field label="Buscar productos publicados">
                  <input className="vnd-input" value={productQuery} onChange={event => setProductQuery(event.target.value)} />
                </Field>
                {productsError ? <button type="button" className="vnd-btn vnd-btn-secondary vnd-btn-sm" onClick={() => setProductsRetry(value => value + 1)}>Reintentar carga de productos</button> : productsLoading ? <span>Cargando productos...</span> : (
                  <div style={{ maxHeight: 240, overflowY: 'auto', display: 'grid', gap: 6 }}>
                    {products.filter(product => !selectedIds.includes(product.id) && product.name.toLocaleLowerCase().includes(productQuery.toLocaleLowerCase())).map(product => (
                      <button key={product.id} type="button" className="vnd-btn vnd-btn-secondary vnd-btn-sm" disabled={selectedIds.length >= 4} onClick={() => update('featuredProductIds', [...selectedIds, product.id])}>Agregar {product.name}</button>
                    ))}
                    {products.length === 0 && <span>No hay productos publicados.</span>}
                  </div>
                )}
              </>
            )}
          </Section>
          </div>

          {/* Tipografía */}
          <div hidden={editorSection !== 'design'}>
          <Section title="Tipografía">
            <Field label="Fuente tipográfica">
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                {STORE_FONT_OPTIONS.filter(f => !f.legacy || f.value === originalFont.current || f.value === cfg.storeFont).map(f => {
                  const selected = (cfg.storeFont ?? '') === f.value;
                  return (
                    <button
                      key={f.value || 'system'}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => update('storeFont', f.value)}
                      style={{
                        padding: '8px 6px',
                        borderRadius: 8,
                        border: selected ? '2px solid var(--vnd-accent)' : '1px solid var(--vnd-border)',
                        background: selected ? 'rgba(245,197,24,0.12)' : 'var(--vnd-bg)',
                        cursor: 'pointer',
                        fontFamily: f.css,
                        fontSize: '0.72rem',
                        fontWeight: selected ? 700 : 400,
                        color: selected ? 'var(--vnd-accent)' : 'var(--vnd-text)',
                      }}
                    >
                      {f.name}
                    </button>
                  );
                })}
              </div>
            </Field>
            {STORE_FONT_OPTIONS.some(font => font.legacy && font.value === cfg.storeFont) && (
              <p style={{ margin: 0, fontSize: '0.75rem', color: 'var(--vnd-text-secondary)' }}>Esta fuente externa guardada puede no estar disponible. Las fuentes del sistema funcionan sin conexión externa.</p>
            )}
            <Field label="Título de portada" hint={`Tamaño: ${cfg.heroTitleFontSize ?? 28}px`}>
              <div style={{ display: 'grid', gridTemplateColumns: '40px 1fr', gap: 8, alignItems: 'center' }}>
                <input
                  type="color"
                  value={cfg.heroTitleColor ?? '#ffffff'}
                  onChange={e => update('heroTitleColor', e.target.value)}
                  title="Color del título"
                  style={{ width: 40, height: 40, border: 'none', borderRadius: 8, cursor: 'pointer', padding: 2, background: 'var(--vnd-border)' }}
                />
                <input
                  type="range" min={16} max={52} step={2}
                  aria-label="Tamaño del título de portada"
                  value={cfg.heroTitleFontSize ?? 28}
                  onChange={e => update('heroTitleFontSize', Number(e.target.value))}
                  style={{ width: '100%', accentColor: 'var(--vnd-accent)' }}
                />
              </div>
            </Field>
            <Field label="Descripción de portada" hint={`Tamaño: ${cfg.heroDescFontSize ?? 14}px`}>
              <div style={{ display: 'grid', gridTemplateColumns: '40px 1fr', gap: 8, alignItems: 'center' }}>
                <input
                  type="color"
                  value={cfg.heroDescColor ?? '#94a3b8'}
                  onChange={e => update('heroDescColor', e.target.value)}
                  title="Color de la descripción"
                  style={{ width: 40, height: 40, border: 'none', borderRadius: 8, cursor: 'pointer', padding: 2, background: 'var(--vnd-border)' }}
                />
                <input
                  type="range" min={10} max={22} step={1}
                  aria-label="Tamaño de la descripción de portada"
                  value={cfg.heroDescFontSize ?? 14}
                  onChange={e => update('heroDescFontSize', Number(e.target.value))}
                  style={{ width: '100%', accentColor: 'var(--vnd-accent)' }}
                />
              </div>
            </Field>
            <Field label="Títulos de sección">
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  type="color"
                  value={cfg.sectionTitleColor ?? '#0f172a'}
                  onChange={e => update('sectionTitleColor', e.target.value)}
                  style={{ width: 40, height: 40, border: 'none', borderRadius: 8, cursor: 'pointer', padding: 2, background: 'var(--vnd-border)', flexShrink: 0 }}
                />
                <input className="vnd-input" value={cfg.sectionTitleColor ?? '#0f172a'} onChange={e => update('sectionTitleColor', e.target.value)} maxLength={9} style={{ flex: 1 }} />
              </div>
            </Field>
          </Section>

          {/* Botones y fondo */}
          <Section title="Botones y fondo">
            <Field label="Radio de esquinas de botones" hint={`${cfg.btnRadius ?? 8}px`}>
              <input
                type="range" min={0} max={32} step={2}
                aria-label="Radio de esquinas de botones"
                value={cfg.btnRadius ?? 8}
                onChange={e => update('btnRadius', Number(e.target.value))}
                style={{ width: '100%', accentColor: 'var(--vnd-accent)' }}
              />
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.68rem', color: 'var(--vnd-text-muted)', marginTop: -2 }}>
                <span>Cuadrado</span><span>Redondeado</span>
              </div>
            </Field>
            <Field label="Color de fondo del contenido">
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  type="color"
                  value={cfg.bodyBg ?? '#f8fafc'}
                  onChange={e => update('bodyBg', e.target.value)}
                  style={{ width: 40, height: 40, border: 'none', borderRadius: 8, cursor: 'pointer', padding: 2, background: 'var(--vnd-border)', flexShrink: 0 }}
                />
                <input className="vnd-input" value={cfg.bodyBg ?? '#f8fafc'} onChange={e => update('bodyBg', e.target.value)} maxLength={9} style={{ flex: 1 }} />
              </div>
            </Field>
          </Section>

          {/* Colors */}
          <Section title="Colores">
            {contrastWarnings.length > 0 && <p role="status" style={{ margin: 0, color: 'var(--vnd-warning)', fontSize: '0.8rem' }}>Revisá el contraste o el formato de color: {contrastWarnings.join(', ')}. Se recomienda una relación mínima de 4.5:1.</p>}
            {cfg.heroCoverImage && <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--vnd-text-secondary)' }}>La legibilidad sobre fotografías depende de la imagen; revisala en la vista previa.</p>}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
              {PALETTES.map(p => {
                const selected = cfg.heroGrad1 === p.grad1 && cfg.accentColor === p.accent;
                return (
                  <button
                    key={p.name}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => applyPalette(p)}
                    style={{
                      border: selected ? `2px solid ${p.accent}` : '2px solid transparent',
                      borderRadius: 10, cursor: 'pointer', overflow: 'hidden', padding: 0,
                      outline: selected ? `3px solid ${p.accent}55` : 'none',
                    }}
                  >
                    <div style={{ background: `linear-gradient(135deg, ${p.grad1}, ${p.grad2})`, padding: '10px 8px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
                      <div style={{ width: 24, height: 24, borderRadius: '50%', background: p.accent, border: '2px solid rgba(255,255,255,0.3)' }} />
                      <span style={{ fontSize: '0.68rem', fontWeight: 700, color: 'rgba(255,255,255,0.85)' }}>{p.name}</span>
                    </div>
                  </button>
                );
              })}
            </div>
            <div className="vnd-form-grid">
              <Field label="Color acento">
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input type="color" value={cfg.accentColor} onChange={e => update('accentColor', e.target.value)} style={{ width: 36, height: 36, border: 'none', borderRadius: 8, cursor: 'pointer', padding: 0, background: 'none' }} />
                  <input className="vnd-input" value={cfg.accentColor} onChange={e => update('accentColor', e.target.value)} maxLength={7} style={{ flex: 1 }} />
                </div>
              </Field>
              <Field label="Texto sobre acento">
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input type="color" value={cfg.accentText} onChange={e => update('accentText', e.target.value)} style={{ width: 36, height: 36, border: 'none', borderRadius: 8, cursor: 'pointer', padding: 0, background: 'none' }} />
                  <input className="vnd-input" value={cfg.accentText} onChange={e => update('accentText', e.target.value)} maxLength={7} style={{ flex: 1 }} />
                </div>
              </Field>
            </div>
          </Section>
          </div>

          {/* Categories */}
          <div hidden={editorSection !== 'content'}>
          <Section title="Categorías de tu tienda">
            <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--vnd-text-muted)' }}>Los filtros se generan automáticamente a partir de tus productos publicados. Cambiá la categoría desde la edición del producto.</p>
            {productsError ? <button type="button" className="vnd-btn vnd-btn-secondary vnd-btn-sm" onClick={() => setProductsRetry(value => value + 1)}>Reintentar carga de productos</button>
              : <span style={{ fontSize: '0.8rem' }}>{productsLoading ? 'Cargando categorías...' : storeCategories(products, categoryLabels).map(category => storeCategoryLabel(category, categoryLabels)).join(' · ') || 'Todavía no hay productos publicados.'}</span>}
          </Section>
          </div>

          <div hidden={editorSection !== 'publish'}>
            <Section title="Buscadores y redes sociales">
              <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--vnd-text-secondary)' }}>Estos textos describen la versión guardada. Las plataformas pueden actualizar sus vistas con demora.</p>
              <Field label="Título para compartir" hint={`${(cfg.seoTitle ?? '').length}/60 caracteres. Si lo dejás vacío se usa el nombre de la tienda.`}>
                <input className="vnd-input" value={cfg.seoTitle ?? ''} onChange={event => update('seoTitle', event.target.value)} maxLength={60} />
              </Field>
              <Field label="Descripción para compartir" hint={`${(cfg.seoDescription ?? '').length}/160 caracteres. Si la dejás vacía se usa la descripción de portada.`}>
                <textarea className="vnd-input" value={cfg.seoDescription ?? ''} onChange={event => update('seoDescription', event.target.value)} maxLength={160} rows={3} />
              </Field>
            </Section>
            <Section title="Publicar y compartir">
              <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--vnd-text-secondary)', lineHeight: 1.5 }}>
                Guardá tus cambios para que aparezcan en la tienda pública. El enlace abre siempre la última versión guardada.
              </p>
              <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--vnd-text-secondary)', lineHeight: 1.5 }}>
                Para verla como cliente, abrí el enlace en una ventana privada o con una cuenta de cliente. La sesión de vendedor mantiene su acceso separado.
              </p>
              <div className="vnd-store-share-url">{shareUrl}</div>
              <button
                type="button"
                className="vnd-btn vnd-btn-secondary vnd-btn-sm"
                onClick={async () => {
                  try {
                    if (!navigator.clipboard) throw new Error('Portapapeles no disponible');
                    await navigator.clipboard.writeText(shareUrl);
                    alert('Enlace copiado.');
                  } catch {
                    alert('No se pudo copiar el enlace. Podés seleccionarlo y copiarlo manualmente.');
                  }
                }}
                style={{ alignSelf: 'flex-start' }}
              >
                Copiar enlace
              </button>
            </Section>
          </div>

        </div>

        {/* ══ RIGHT: LIVE PREVIEW ═══════════════════════════════ */}
        <div id="vista-previa-tienda" className="vnd-store-preview">
          <div className="vnd-store-preview-header">
            <div>
              <h2>Vista previa</h2>
              <p>{hasChanges ? 'Incluye cambios sin guardar.' : 'Muestra la configuración actual.'}</p>
            </div>
            <a href={storeUrl} target="_blank" rel="noreferrer" style={{ fontSize: '0.78rem', color: 'var(--vnd-accent)', fontWeight: 600, textDecoration: 'none' }}>
              Abrir tienda guardada ↗
            </a>
          </div>
          <div className="vnd-store-preview-controls" role="group" aria-label="Tamaño de vista previa">
            <button type="button" aria-pressed={previewMode === 'mobile'} onClick={() => setPreviewMode('mobile')}>Celular</button>
            <button type="button" aria-pressed={previewMode === 'desktop'} onClick={() => setPreviewMode('desktop')}>Computadora</button>
          </div>
          <div className="vnd-store-preview-frame">
            <StorePreviewFrame mode={previewMode} preview={{ vendorId, cfg: previewCfg, products, categoryLabels, productsLoading, productsError, verified }} />
          </div>
          <p className="vnd-store-preview-note">Usa la tienda real con el ancho seleccionado. Los enlaces están desactivados en esta vista; el encabezado del catálogo no se muestra.</p>
        </div>
        {cropFile && <ImageCropper file={cropFile.file} kind={cropFile.kind} busy={logoUploading} onCancel={() => setCropFile(null)} onApply={applyImage} />}
      </div>
    </div>
  );
}
