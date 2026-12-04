import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';

const source = await readFile(new URL('../src/lib/documentPolicy.ts', import.meta.url), 'utf8');
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const exports = {};
vm.runInNewContext(js, { exports, module: { exports }, require: () => ({}) });
const policy = exports;

const DAY = 24 * 60 * 60 * 1000;
const future = days => new Date(Date.now() + days * DAY).toISOString();
const past = days => new Date(Date.now() - days * DAY).toISOString();

function doc(docType, status = 'approved', extra = {}) {
  return {
    id: `${docType}-${status}`,
    role: 'driver',
    doc_type: docType,
    status,
    expires_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...extra,
  };
}

function completeDriverDocs(vehicle = 'moto', overrides = {}) {
  return [
    doc('cedula_frente', 'approved', { expires_at: future(180) }),
    doc('antecedentes', 'approved', { expires_at: future(180) }),
    doc('domicilio'),
    doc(`${vehicle}_registro_frente`, 'approved', { expires_at: future(180) }),
    doc(`${vehicle}_registro_dorso`, 'approved', { expires_at: future(180) }),
    doc(`${vehicle}_cedula_verde_frente`),
    doc(`${vehicle}_cedula_verde_dorso`),
  ].map(d => ({ ...d, ...(overrides[d.doc_type] ?? {}) }));
}

test('driver completo queda operativo con exactamente 7 documentos requeridos', () => {
  const summary = policy.buildDocumentSummary('driver', completeDriverDocs('moto'), { vehicleType: 'moto' });
  assert.equal(summary.items.length, 7);
  assert.equal(summary.counts.approved, 7);
  assert.equal(summary.counts.missing, 0);
  assert.equal(summary.operational, true);
  assert.equal(summary.status, 'approved');
});

test('documentos de otros vehículos no inflan el progreso del vehículo activo', () => {
  const docs = completeDriverDocs('auto');
  const summary = policy.buildDocumentSummary('driver', docs, { vehicleType: 'moto' });
  assert.equal(summary.items.length, 7);
  assert.equal(summary.counts.approved, 3, 'sólo los 3 personales están aprobados para moto');
  assert.equal(summary.counts.missing, 4, 'faltan los 4 documentos del vehículo activo');
  assert.equal(summary.operational, false);

  const all = policy.buildDocumentSummary('driver', docs, { evaluateAllVehicles: true });
  assert.equal(all.vehicles.length, 4);
  assert.equal(all.vehicles.find(v => v.type === 'auto')?.operational, true);
  assert.equal(all.operational, true, 'al menos un vehículo completo habilita la operación');
});

test('un documento aprobado pero vencido cuenta como vencido y bloquea', () => {
  const docs = completeDriverDocs('moto', {
    cedula_frente: { expires_at: past(1) },
  });
  const summary = policy.buildDocumentSummary('driver', docs, { vehicleType: 'moto' });
  assert.equal(summary.items.find(i => i.key === 'cedula_frente')?.status, 'expired');
  assert.equal(summary.counts.expired, 1);
  assert.equal(summary.operational, false);
  assert.deepEqual(Array.from(summary.alerts.expired), ['cedula_frente']);
  assert.equal(policy.classifyDocumentGroup('driver', docs), 'vencidos');
});

test('rechazado, pendiente y faltante se clasifican sin contar filas de más', () => {
  const pending = completeDriverDocs('moto', {
    moto_registro_frente: { status: 'pending' },
  });
  const s1 = policy.buildDocumentSummary('driver', pending, { vehicleType: 'moto' });
  assert.equal(s1.counts.pending, 1);
  assert.equal(s1.operational, false);
  assert.equal(policy.classifyDocumentGroup('driver', pending), 'listos');

  const rejected = completeDriverDocs('moto', {
    antecedentes: { status: 'rejected', rejection_reason: 'Ilegible' },
  });
  assert.equal(policy.classifyDocumentGroup('driver', rejected), 'rechazados');

  const incomplete = completeDriverDocs('moto').filter(d => d.doc_type !== 'domicilio');
  const s3 = policy.buildDocumentSummary('driver', incomplete, { vehicleType: 'moto' });
  assert.equal(s3.counts.missing, 1);
  assert.equal(s3.missing[0], 'domicilio');
  assert.equal(policy.classifyDocumentGroup('driver', incomplete), 'incompletos');
});

test('si hay dos filas del mismo tipo se usa la más reciente', () => {
  const old = { ...doc('cedula_frente', 'rejected', {
    created_at: new Date(Date.now() - 10_000).toISOString(),
    updated_at: new Date(Date.now() - 10_000).toISOString(),
  }), role: 'client' };
  const fresh = { ...doc('cedula_frente', 'pending', {
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }), role: 'client' };
  const summary = policy.buildDocumentSummary('client', [old, fresh]);
  assert.equal(summary.items.find(i => i.key === 'cedula_frente')?.status, 'pending');
});

test('el rol se resuelve y valida en el servidor, no por el navegador', () => {
  assert.deepEqual(Array.from(policy.allowedUploadRoles('cliente')), ['client']);
  assert.deepEqual(Array.from(policy.allowedUploadRoles('driver')), ['driver', 'client']);
  assert.deepEqual(Array.from(policy.allowedUploadRoles('tecnico')), ['tecnico', 'client']);
  assert.deepEqual(Array.from(policy.allowedUploadRoles('vendedor')), ['vendedor', 'client']);
  assert.deepEqual(Array.from(policy.allowedUploadRoles('admin')), []);

  assert.equal(policy.isValidDocType('client', 'antecedentes'), false);
  assert.equal(policy.isValidDocType('client', 'cedula_frente'), true);
  assert.equal(policy.isValidDocType('tecnico', 'selfie_cedula'), true);
  assert.equal(policy.isValidDocType('driver', 'antecedentes'), true);
  assert.equal(policy.isValidDocType('driver', 'moto_registro_frente'), true);
  assert.equal(policy.isValidDocType('driver', 'auto_registro_frente'), true);
  assert.equal(policy.isValidDocType('driver', 'registro_frente'), false);
  assert.equal(policy.isValidDocType('vendedor', 'ruc_documento'), true);

  assert.deepEqual(
    Array.from(policy.getRequiredDocTypes('driver', { vehicleType: 'auto' }).filter(k => k.startsWith('auto_'))),
    ['auto_registro_frente', 'auto_registro_dorso', 'auto_cedula_verde_frente', 'auto_cedula_verde_dorso'],
  );
});

test('vencimientos: fecha pasada rechazada, fecha futura normalizada al fin del día', () => {
  const pastDate = new Date(Date.now() - DAY).toISOString().slice(0, 10);
  assert.equal(policy.validateExpiryValue(pastDate).ok, false);
  assert.equal(policy.validateExpiryValue('no-es-fecha').ok, false);
  assert.equal(policy.validateExpiryValue(undefined).provided, false);
  assert.equal(policy.validateExpiryValue(null).value, null);

  const futureDate = new Date(Date.now() + 30 * DAY).toISOString().slice(0, 10);
  const result = policy.validateExpiryValue(futureDate);
  assert.equal(result.ok, true);
  assert.match(result.value, /T23:59:59\.999Z$/);

  const tooFar = new Date(Date.now() + 11 * 365 * DAY).toISOString().slice(0, 10);
  assert.equal(policy.validateExpiryValue(tooFar).ok, false);
});

test('vendedor: los cuatro documentos habilitan la cuenta y uno faltante la deja incompleta', () => {
  const docs = [
    doc('cedula_frente'),
    doc('ruc_documento'),
    doc('constancia_bancaria'),
    doc('registro_comercial'),
  ].map(d => ({ ...d, role: 'vendedor' }));

  const complete = policy.buildDocumentSummary('vendedor', docs);
  assert.equal(complete.items.length, 4);
  assert.equal(complete.operational, true);
  assert.equal(policy.classifyDocumentGroup('vendedor', docs), 'aprobados');

  const incomplete = policy.buildDocumentSummary('vendedor', docs.slice(0, 3));
  assert.equal(incomplete.counts.missing, 1);
  assert.equal(incomplete.operational, false);
  assert.equal(policy.classifyDocumentGroup('vendedor', docs.slice(0, 3)), 'incompletos');
});

test('cliente: una cédula aprobada pero vencida no verifica la identidad', () => {
  const docs = [
    { ...doc('selfie_cedula'), role: 'client' },
    { ...doc('cedula_frente', 'approved', { expires_at: past(1) }), role: 'client' },
  ];
  const summary = policy.buildDocumentSummary('client', docs);
  assert.equal(summary.counts.approved, 1);
  assert.equal(summary.counts.expired, 1);
  assert.equal(summary.operational, false);
  assert.equal(policy.classifyDocumentGroup('client', docs), 'vencidos');
});

test('el prefijo de vehículo más largo gana (moto_carro no se confunde con moto)', () => {
  const motoCarro = policy.parseVehicleDocType('moto_carro_registro_frente');
  assert.equal(motoCarro.vehicleType, 'moto_carro');
  assert.equal(motoCarro.baseKey, 'registro_frente');

  const moto = policy.parseVehicleDocType('moto_registro_frente');
  assert.equal(moto.vehicleType, 'moto');
  assert.equal(moto.baseKey, 'registro_frente');

  assert.equal(policy.parseVehicleDocType('registro_frente'), null);
  assert.equal(policy.isExpiryRequired('driver', 'moto_registro_frente'), true);
  assert.equal(policy.isExpiryRequired('driver', 'moto_cedula_verde_frente'), false);
});

test('documentos legacy aprobados sin vencimiento quedan visibles como fecha faltante', () => {
  const docs = completeDriverDocs('moto', {
    cedula_frente: { expires_at: null },
    moto_registro_dorso: { expires_at: null },
  });

  const active = policy.buildDocumentSummary('driver', docs, { vehicleType: 'moto' });
  assert.equal(active.operational, true, 'se mantiene la compatibilidad operativa');
  assert.deepEqual(Array.from(active.missingExpiry), ['cedula_frente', 'moto_registro_dorso']);

  const all = policy.buildDocumentSummary('driver', docs, { evaluateAllVehicles: true });
  assert.deepEqual(
    Array.from(all.missingExpiry),
    ['cedula_frente', 'moto_registro_dorso'],
    'el resumen global no duplica documentos personales por vehículo',
  );

  const client = policy.buildDocumentSummary('client', [
    { ...doc('selfie_cedula'), role: 'client' },
    { ...doc('cedula_frente', 'approved', { expires_at: null }), role: 'client' },
  ]);
  assert.deepEqual(Array.from(client.missingExpiry), ['cedula_frente']);
  assert.equal(policy.isExpiryRequired('client', 'cedula_frente'), true);
});
