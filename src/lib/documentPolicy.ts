/**
 * Reglas únicas de documentos KYC (driver, técnico, cliente y vendedor).
 *
 * Este módulo es puro: se puede usar tanto en el servidor como en el
 * navegador. La idea es que la UI, la API de subida y el panel admin
 * trabajen con la misma lista de documentos requeridos, los mismos
 * vencimientos y el mismo estado derivado.
 */

export type DocRole = 'driver' | 'tecnico' | 'client' | 'vendedor';
export type DocStatus = 'pending' | 'approved' | 'rejected';
export type DocDerivedStatus = 'missing' | 'pending' | 'approved' | 'rejected' | 'expired';
export type DocClassification = 'listos' | 'incompletos' | 'rechazados' | 'vencidos' | 'aprobados';

export interface DocumentLike {
  id?: string;
  driver_email?: string;
  role?: string;
  doc_type: string;
  status: string;
  rejection_reason?: string | null;
  expires_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface DocDefinition {
  key: string;
  label: string;
  requiresExpiry: boolean;
}

export interface VehicleTypeDefinition {
  value: string;
  label: string;
}

/** Días de anticipación con los que avisamos que un documento está por vencer. */
export const EXPIRY_WARN_DAYS = 30;

export const VEHICLE_TYPES: VehicleTypeDefinition[] = [
  { value: 'moto', label: 'Moto' },
  { value: 'auto', label: 'Auto' },
  { value: 'moto_carro', label: 'Moto carro' },
  { value: 'camion', label: 'Camión' },
];

export const VEHICLE_PREFIXES = ['moto_carro', 'moto', 'auto', 'camion'] as const;

export const PERSONAL_DOCS: DocDefinition[] = [
  { key: 'cedula_frente', label: 'Cédula — frente', requiresExpiry: true },
  { key: 'antecedentes', label: 'Antecedentes policiales', requiresExpiry: true },
  { key: 'domicilio', label: 'Comprobante de domicilio', requiresExpiry: false },
];

export const VEHICLE_DOCS: DocDefinition[] = [
  { key: 'registro_frente', label: 'Registro de conducir — frente', requiresExpiry: true },
  { key: 'registro_dorso', label: 'Registro de conducir — dorso', requiresExpiry: true },
  { key: 'cedula_verde_frente', label: 'Cédula verde — frente', requiresExpiry: false },
  { key: 'cedula_verde_dorso', label: 'Cédula verde — dorso', requiresExpiry: false },
];

export const TECNICO_DOCS: DocDefinition[] = [
  { key: 'selfie_cedula', label: 'Selfie con cédula', requiresExpiry: false },
  { key: 'cedula_frente', label: 'Cédula — frente', requiresExpiry: true },
  { key: 'antecedentes', label: 'Antecedentes policiales', requiresExpiry: true },
  { key: 'domicilio', label: 'Comprobante de domicilio', requiresExpiry: false },
];

export const CLIENT_DOCS: DocDefinition[] = [
  { key: 'selfie_cedula', label: 'Selfie con cédula', requiresExpiry: false },
  { key: 'cedula_frente', label: 'Cédula — frente', requiresExpiry: true },
];

export const VENDOR_DOCS: DocDefinition[] = [
  { key: 'cedula_frente', label: 'Cédula — frente', requiresExpiry: false },
  { key: 'ruc_documento', label: 'RUC / documento tributario', requiresExpiry: false },
  { key: 'constancia_bancaria', label: 'Constancia bancaria', requiresExpiry: false },
  { key: 'registro_comercial', label: 'Registro comercial', requiresExpiry: false },
];

const DOCS_BY_ROLE: Record<DocRole, DocDefinition[]> = {
  driver: [...PERSONAL_DOCS, ...VEHICLE_DOCS],
  tecnico: TECNICO_DOCS,
  client: CLIENT_DOCS,
  vendedor: VENDOR_DOCS,
};

/** Normaliza los nombres de rol que usa la base de datos. */
export function normalizeDocRole(role: string | null | undefined): DocRole | null {
  if (!role) return null;
  if (role === 'client' || role === 'cliente') return 'client';
  if (role === 'driver' || role === 'tecnico' || role === 'vendedor') return role;
  return null;
}

/** Rol real de la app (users.role) → rol de documentos. */
export function userRoleToDocRole(role: string | null | undefined): DocRole | null {
  return normalizeDocRole(role);
}

/**
 * Roles de documentos que puede subir un usuario autenticado.
 * Los driver/técnico pueden usar el modo cliente y subir sus documentos
 * de identidad como cliente. Un cliente nunca puede subir documentos de
 * driver/técnico: el rol se resuelve en el servidor, no en el navegador.
 */
export function allowedUploadRoles(userRole: string | null | undefined): DocRole[] {
  switch (userRole) {
    case 'driver':   return ['driver', 'client'];
    case 'tecnico':  return ['tecnico', 'client'];
    case 'vendedor': return ['vendedor', 'client'];
    case 'cliente':
    case 'client':   return ['client'];
    default:         return [];
  }
}

export function parseVehicleDocType(docType: string): { vehicleType: string; baseKey: string } | null {
  for (const prefix of VEHICLE_PREFIXES) {
    if (docType.startsWith(prefix + '_')) {
      return { vehicleType: prefix, baseKey: docType.slice(prefix.length + 1) };
    }
  }
  return null;
}

export function isVehicleType(value: string): boolean {
  return VEHICLE_TYPES.some(v => v.value === value);
}

export function vehicleTypeLabel(value: string): string {
  return VEHICLE_TYPES.find(v => v.value === value)?.label ?? value;
}

/** Definición de un documento para un rol concreto. */
export function getDocDefinition(role: DocRole, docType: string): DocDefinition | null {
  if (role === 'driver') {
    const personal = PERSONAL_DOCS.find(d => d.key === docType);
    if (personal) return personal;
    const parsed = parseVehicleDocType(docType);
    if (!parsed) return null;
    return VEHICLE_DOCS.find(d => d.key === parsed.baseKey) ?? null;
  }
  return DOCS_BY_ROLE[role].find(d => d.key === docType) ?? null;
}

export function isValidDocType(role: DocRole, docType: string): boolean {
  return getDocDefinition(role, docType) !== null;
}

export function isExpiryRequired(role: DocRole, docType: string): boolean {
  return getDocDefinition(role, docType)?.requiresExpiry === true;
}

export function docTypeLabel(docType: string): string {
  const parsed = parseVehicleDocType(docType);
  const baseKey = parsed?.baseKey ?? docType;
  for (const defs of Object.values(DOCS_BY_ROLE)) {
    const found = defs.find(d => d.key === baseKey);
    if (found) return found.label;
  }
  return baseKey.replace(/_/g, ' ');
}

/** Tipos requeridos para un rol. En driver se requiere indicar el vehículo. */
export function getRequiredDocTypes(role: DocRole, options?: { vehicleType?: string }): string[] {
  if (role === 'driver') {
    const vehicleType = options?.vehicleType && isVehicleType(options.vehicleType)
      ? options.vehicleType
      : 'moto';
    return [
      ...PERSONAL_DOCS.map(d => d.key),
      ...VEHICLE_DOCS.map(d => `${vehicleType}_${d.key}`),
    ];
  }
  return DOCS_BY_ROLE[role].map(d => d.key);
}

export function getRequiredDocDefinitions(role: DocRole, vehicleType?: string): DocDefinition[] {
  if (role === 'driver') {
    const label = vehicleTypeLabel(vehicleType || 'moto');
    return [
      ...PERSONAL_DOCS,
      ...VEHICLE_DOCS.map(d => ({ ...d, label: `${d.label} (${label})` })),
    ];
  }
  return DOCS_BY_ROLE[role];
}

export function daysUntil(dateValue: string | null | undefined, now = Date.now()): number | null {
  if (!dateValue) return null;
  const ts = new Date(dateValue).getTime();
  if (Number.isNaN(ts)) return null;
  return Math.ceil((ts - now) / 86_400_000);
}

export function isExpired(dateValue: string | null | undefined, now = Date.now()): boolean {
  const days = daysUntil(dateValue, now);
  return days !== null && days <= 0;
}

export type ExpiryValidation =
  | { ok: true; provided: true; value: string | null }
  | { ok: true; provided: false; value: undefined }
  | { ok: false; error: string };

/**
 * Valida una fecha de vencimiento enviada por un cliente o por el admin.
 * Acepta YYYY-MM-DD (se normaliza al final del día UTC) o ISO completo.
 * Por defecto exige fecha futura y un máximo de 10 años.
 */
export function validateExpiryValue(
  value: unknown,
  options?: { now?: number; maxYears?: number; requireFuture?: boolean },
): ExpiryValidation {
  if (value === undefined) return { ok: true, provided: false, value: undefined };
  if (value === null || value === '') return { ok: true, provided: true, value: null };
  if (typeof value !== 'string') return { ok: false, error: 'Fecha de vencimiento inválida' };

  const raw = value.trim();
  if (!raw) return { ok: true, provided: true, value: null };

  const isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw);
  const parsed = new Date(isDateOnly ? `${raw}T23:59:59.999Z` : raw);
  const ts = parsed.getTime();
  if (Number.isNaN(ts)) return { ok: false, error: 'Fecha de vencimiento inválida' };

  const now = options?.now ?? Date.now();
  const maxYears = options?.maxYears ?? 10;
  const max = now + maxYears * 365 * 24 * 60 * 60 * 1000;
  if ((options?.requireFuture ?? true) && ts <= now) {
    return { ok: false, error: 'La fecha de vencimiento debe ser futura' };
  }
  if (ts > max) return { ok: false, error: 'La fecha de vencimiento es demasiado lejana' };

  return { ok: true, provided: true, value: parsed.toISOString() };
}

export interface DocumentItem {
  key: string;
  label: string;
  status: DocDerivedStatus;
  rawStatus: DocStatus | null;
  requiresExpiry: boolean;
  expiresAt: string | null;
  daysLeft: number | null;
  expiringSoon: boolean;
  rejectionReason: string | null;
  updatedAt: string | null;
  docId: string | null;
  filePath?: string | null;
}

export interface DocumentCounts {
  approved: number;
  pending: number;
  rejected: number;
  missing: number;
  expired: number;
  expiringSoon: number;
}

export interface VehicleSummary {
  type: string;
  label: string;
  items: DocumentItem[];
  counts: DocumentCounts;
  status: DocDerivedStatus;
  operational: boolean;
  missing: string[];
  hasRejected: boolean;
  hasExpired: boolean;
  hasPending: boolean;
}

export interface DocumentSummary {
  role: DocRole;
  vehicleType: string | null;
  items: DocumentItem[];
  counts: DocumentCounts;
  status: DocDerivedStatus;
  operational: boolean;
  allApproved: boolean;
  hasRejected: boolean;
  hasExpired: boolean;
  hasPending: boolean;
  hasMissing: boolean;
  missing: string[];
  /** Documentos aprobados que exigen vencimiento y todavía no lo tienen. */
  missingExpiry: string[];
  alerts: {
    expired: string[];
    soon: string[];
    notApproved: string[];
  };
  vehicles: VehicleSummary[];
  nextExpiry: string | null;
  actionRequired: DocumentItem | null;
}

function normalizeDocs(docs: DocumentLike[]): Map<string, DocumentLike> {
  const map = new Map<string, DocumentLike>();
  for (const doc of docs) {
    if (!doc || typeof doc.doc_type !== 'string') continue;
    const previous = map.get(doc.doc_type);
    if (!previous) {
      map.set(doc.doc_type, doc);
      continue;
    }
    const prevTs = new Date(previous.updated_at || previous.created_at || 0).getTime();
    const nextTs = new Date(doc.updated_at || doc.created_at || 0).getTime();
    if (nextTs >= prevTs) map.set(doc.doc_type, doc);
  }
  return map;
}

function deriveStatus(doc: DocumentLike | undefined, now: number): DocDerivedStatus {
  if (!doc) return 'missing';
  if (doc.status === 'rejected') return 'rejected';
  if (doc.status === 'pending') return 'pending';
  if (doc.status === 'approved') {
    return isExpired(doc.expires_at, now) ? 'expired' : 'approved';
  }
  return 'missing';
}

function buildItems(
  role: DocRole,
  requiredKeys: string[],
  docsMap: Map<string, DocumentLike>,
  now: number,
): DocumentItem[] {
  return requiredKeys.map(key => {
    const doc = docsMap.get(key);
    const definition = getDocDefinition(role, key);
    const status = deriveStatus(doc, now);
    const daysLeft = daysUntil(doc?.expires_at, now);
    return {
      key,
      label: docTypeLabel(key),
      status,
      rawStatus: (doc?.status as DocStatus | undefined) ?? null,
      requiresExpiry: definition?.requiresExpiry === true,
      expiresAt: doc?.expires_at ?? null,
      daysLeft,
      expiringSoon: status === 'approved' && daysLeft !== null && daysLeft > 0 && daysLeft <= EXPIRY_WARN_DAYS,
      rejectionReason: doc?.rejection_reason ?? null,
      updatedAt: doc?.updated_at ?? doc?.created_at ?? null,
      docId: doc?.id ?? null,
      filePath: null,
    };
  });
}

function countItems(items: DocumentItem[]): DocumentCounts {
  return {
    approved: items.filter(i => i.status === 'approved').length,
    pending: items.filter(i => i.status === 'pending').length,
    rejected: items.filter(i => i.status === 'rejected').length,
    missing: items.filter(i => i.status === 'missing').length,
    expired: items.filter(i => i.status === 'expired').length,
    expiringSoon: items.filter(i => i.expiringSoon).length,
  };
}

function missingExpiryKeys(items: DocumentItem[]): string[] {
  return items
    .filter(i => i.status === 'approved' && i.requiresExpiry && !i.expiresAt)
    .map(i => i.key);
}

function summaryStatus(items: DocumentItem[], counts: DocumentCounts): DocDerivedStatus {
  if (counts.rejected > 0) return 'rejected';
  if (counts.expired > 0) return 'expired';
  if (counts.missing > 0) return 'missing';
  if (counts.pending > 0) return 'pending';
  return 'approved';
}

function firstActionItem(items: DocumentItem[]): DocumentItem | null {
  const order: DocDerivedStatus[] = ['rejected', 'expired', 'missing', 'pending'];
  for (const status of order) {
    const found = items.find(i => i.status === status);
    if (found) return found;
  }
  return null;
}

function buildVehicleSummary(
  vehicleType: string,
  docsMap: Map<string, DocumentLike>,
  now: number,
): VehicleSummary {
  const items = buildItems('driver', getRequiredDocTypes('driver', { vehicleType }), docsMap, now);
  const counts = countItems(items);
  return {
    type: vehicleType,
    label: vehicleTypeLabel(vehicleType),
    items,
    counts,
    status: summaryStatus(items, counts),
    operational: counts.approved === items.length,
    missing: items.filter(i => i.status === 'missing').map(i => i.key),
    hasRejected: counts.rejected > 0,
    hasExpired: counts.expired > 0,
    hasPending: counts.pending > 0,
  };
}

function aggregateVehicles(vehicles: VehicleSummary[]): {
  hasRejected: boolean;
  hasExpired: boolean;
  hasPending: boolean;
  hasMissing: boolean;
  nextExpiry: string | null;
} {
  const allItems = vehicles.flatMap(v => v.items);
  const futureExpiries = allItems
    .filter(i => i.status === 'approved' && i.expiresAt && (i.daysLeft ?? 0) > 0)
    .map(i => i.expiresAt as string)
    .sort();
  return {
    hasRejected: vehicles.some(v => v.hasRejected),
    hasExpired: vehicles.some(v => v.hasExpired),
    hasPending: vehicles.some(v => v.hasPending),
    hasMissing: vehicles.some(v => v.counts.missing > 0),
    nextExpiry: futureExpiries[0] ?? null,
  };
}

/**
 * Construye el estado completo de documentos de un rol.
 *
 * En driver:
 *  - Si se pasa vehicleType, evalúa ese vehículo.
 *  - Con evaluateAllVehicles evalúa los 4 (panel admin).
 *  - Si no, evalúa los vehículos que ya tienen documentos y elige el más completo.
 */
export function buildDocumentSummary(
  role: DocRole,
  docs: DocumentLike[],
  options?: { vehicleType?: string; evaluateAllVehicles?: boolean },
): DocumentSummary {
  const now = Date.now();
  const roleDocs = docs.filter(d => !d.role || normalizeDocRole(d.role) === role);
  const docsMap = normalizeDocs(roleDocs);

  if (role === 'driver') {
    const vehiclesToEvaluate = options?.vehicleType
      ? [options.vehicleType]
      : options?.evaluateAllVehicles
        ? VEHICLE_TYPES.map(v => v.value)
        : (() => {
            const withDocs = VEHICLE_TYPES
              .map(v => v.value)
              .filter(vt => VEHICLE_DOCS.some(d => docsMap.has(`${vt}_${d.key}`)));
            return withDocs.length > 0 ? withDocs : ['moto'];
          })();

    const vehicles = vehiclesToEvaluate
      .filter(isVehicleType)
      .map(vt => buildVehicleSummary(vt, docsMap, now));

    const active = options?.vehicleType
      ? vehicles[0]
      : [...vehicles].sort((a, b) => {
          if (b.counts.approved !== a.counts.approved) return b.counts.approved - a.counts.approved;
          return b.counts.pending - a.counts.pending;
        })[0] ?? buildVehicleSummary('moto', docsMap, now);

    const allVehicles = options?.evaluateAllVehicles && !options.vehicleType
      ? VEHICLE_TYPES.map(v => vehicles.find(x => x.type === v.value) ?? buildVehicleSummary(v.value, docsMap, now))
      : vehicles;

    const aggregate = aggregateVehicles(allVehicles);
    const counts = active.counts;
    const items = active.items;
    const missingExpiry = options?.evaluateAllVehicles && !options.vehicleType
      ? [...new Set(allVehicles.flatMap(v => missingExpiryKeys(v.items)))]
      : missingExpiryKeys(items);
    return {
      role,
      vehicleType: active.type,
      items,
      counts,
      status: active.status,
      operational: active.operational,
      allApproved: counts.approved === items.length,
      hasRejected: options?.evaluateAllVehicles ? aggregate.hasRejected : active.hasRejected,
      hasExpired: options?.evaluateAllVehicles ? aggregate.hasExpired : active.hasExpired,
      hasPending: options?.evaluateAllVehicles ? aggregate.hasPending : active.hasPending,
      hasMissing: options?.evaluateAllVehicles ? aggregate.hasMissing : counts.missing > 0,
      missing: items.filter(i => i.status === 'missing').map(i => i.key),
      missingExpiry,
      alerts: {
        expired: items.filter(i => i.status === 'expired').map(i => i.key),
        soon: items.filter(i => i.expiringSoon).map(i => i.key),
        notApproved: items.filter(i => i.status === 'pending' || i.status === 'rejected' || i.status === 'expired').map(i => i.key),
      },
      vehicles: allVehicles,
      nextExpiry: aggregate.nextExpiry,
      actionRequired: firstActionItem(items),
    };
  }

  const items = buildItems(role, getRequiredDocTypes(role), docsMap, now);
  const counts = countItems(items);
  const futureExpiries = items
    .filter(i => i.status === 'approved' && i.expiresAt && (i.daysLeft ?? 0) > 0)
    .map(i => i.expiresAt as string)
    .sort();

  return {
    role,
    vehicleType: null,
    items,
    counts,
    status: summaryStatus(items, counts),
    operational: counts.approved === items.length,
    allApproved: counts.approved === items.length,
    hasRejected: counts.rejected > 0,
    hasExpired: counts.expired > 0,
    hasPending: counts.pending > 0,
    hasMissing: counts.missing > 0,
    missing: items.filter(i => i.status === 'missing').map(i => i.key),
    missingExpiry: missingExpiryKeys(items),
    alerts: {
      expired: items.filter(i => i.status === 'expired').map(i => i.key),
      soon: items.filter(i => i.expiringSoon).map(i => i.key),
      notApproved: items.filter(i => i.status === 'pending' || i.status === 'rejected' || i.status === 'expired').map(i => i.key),
    },
    vehicles: [],
    nextExpiry: futureExpiries[0] ?? null,
    actionRequired: firstActionItem(items),
  };
}

/**
 * Clasificación que usa el panel admin para decidir en qué cola mostrar
 * a una persona. En driver alcanza con que un vehículo esté completo.
 */
export function classifyDocumentGroup(role: DocRole, docs: DocumentLike[]): DocClassification {
  const summary = buildDocumentSummary(role, docs, {
    evaluateAllVehicles: role === 'driver',
  });

  if (summary.hasRejected) return 'rechazados';

  if (role === 'driver') {
    const vehicles = summary.vehicles;
    if (vehicles.some(v => v.operational)) return 'aprobados';
    if (vehicles.some(v => v.hasExpired)) return 'vencidos';
    if (vehicles.some(v => v.counts.missing === 0 && v.hasPending)) return 'listos';
    return 'incompletos';
  }

  if (summary.hasExpired) return 'vencidos';
  if (summary.allApproved) return 'aprobados';
  if (summary.counts.missing === 0 && summary.hasPending) return 'listos';
  return 'incompletos';
}

/** Etiqueta corta para mostrar el estado de un documento. */
export function docStatusLabel(status: DocDerivedStatus): string {
  switch (status) {
    case 'approved': return 'Aprobado';
    case 'pending': return 'En revisión';
    case 'rejected': return 'Rechazado';
    case 'expired': return 'Vencido';
    default: return 'Sin subir';
  }
}
