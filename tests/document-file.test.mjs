import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';

const source = await readFile(new URL('../src/lib/documentFile.ts', import.meta.url), 'utf8');
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const exports = {};
vm.runInNewContext(js, {
  exports,
  module: { exports },
  require: () => ({}),
  TextDecoder,
  Uint8Array,
});
const files = exports;

function withHeader(header, size = 24) {
  return Buffer.concat([Buffer.from(header), Buffer.alloc(Math.max(0, size - header.length), 0x20)]);
}

test('magic bytes: acepta sólo los formatos permitidos y rechaza MIME falsos', () => {
  const jpeg = withHeader([0xff, 0xd8, 0xff, 0xe0]);
  const png = withHeader([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const webp = Buffer.concat([
    Buffer.from('RIFF'),
    Buffer.from([0x20, 0, 0, 0]),
    Buffer.from('WEBP'),
    Buffer.alloc(12, 0),
  ]);
  const pdf = withHeader([...Buffer.from('%PDF-1.7')]);

  assert.equal(files.validateMagicBytes(jpeg, 'image/jpeg'), true);
  assert.equal(files.validateMagicBytes(png, 'image/png'), true);
  assert.equal(files.validateMagicBytes(webp, 'image/webp'), true);
  assert.equal(files.validateMagicBytes(pdf, 'application/pdf'), true);

  assert.equal(files.validateMagicBytes(jpeg, 'image/png'), false);
  assert.equal(files.validateMagicBytes(pdf, 'image/jpeg'), false);
  assert.equal(files.validateMagicBytes(Buffer.alloc(4), 'image/jpeg'), false);
  assert.equal(files.validateMagicBytes(withHeader([0x00, 0x01, 0x02]), 'image/jpeg'), false);
});

test('PDFs con JavaScript, acciones automáticas o adjuntos se rechazan', () => {
  const safe = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n%%EOF');
  const js = Buffer.from('%PDF-1.7\n1 0 obj\n<< /OpenAction 4 0 R >>\nendobj\n4 0 obj\n<< /S /JavaScript /JS (app.alert(1)) >>\nendobj');
  const launch = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Launch /OpenAction >>\nendobj');
  const embedded = Buffer.from('%PDF-1.7\n1 0 obj\n<< /EmbeddedFile 2 0 R >>\nendobj');

  assert.equal(files.hasDangerousPdfContent(safe), false);
  assert.equal(files.hasDangerousPdfContent(js), true);
  assert.equal(files.hasDangerousPdfContent(launch), true);
  assert.equal(files.hasDangerousPdfContent(embedded), true);
});

test('validateDocumentBuffer combina magic bytes y análisis de PDF', () => {
  const jpeg = withHeader([0xff, 0xd8, 0xff, 0xe0]);
  const safePdf = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF');
  const unsafePdf = Buffer.from('%PDF-1.7\n1 0 obj\n<< /OpenAction 4 0 R >>\n4 0 obj\n<< /S /JavaScript >>\nendobj');

  assert.equal(files.validateDocumentBuffer(jpeg, 'image/jpeg'), null);
  assert.equal(files.validateDocumentBuffer(safePdf, 'application/pdf'), null);
  assert.match(files.validateDocumentBuffer(jpeg, 'application/pdf'), /no es válido/i);
  assert.match(files.validateDocumentBuffer(unsafePdf, 'application/pdf'), /contenido activo/i);
});
