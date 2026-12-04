/**
 * Validaciones binarias de documentos KYC.
 *
 * Se mantiene separado de la API para poder testearlo sin Supabase ni Next.
 * No importar desde componentes cliente: usa TextDecoder para inspeccionar
 * PDFs y está pensado para ejecutarse en el servidor.
 */

/** Valida los magic bytes reales del archivo, sin confiar en el MIME. */
export function validateMagicBytes(buf: Uint8Array, mime: string): boolean {
  if (buf.length < 12) return false;
  if (mime === 'image/jpeg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (mime === 'image/png') {
    return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (mime === 'image/webp') {
    return String.fromCharCode(...buf.subarray(0, 4)) === 'RIFF'
      && String.fromCharCode(...buf.subarray(8, 12)) === 'WEBP';
  }
  if (mime === 'application/pdf') {
    return String.fromCharCode(...buf.subarray(0, 5)) === '%PDF-';
  }
  return false;
}

// Acciones activas que no tienen sentido en un documento de identidad.
// Se rechazan antes de guardar el PDF en el bucket privado.
const ACTIVE_PDF_TOKEN = /(?:[^A-Za-z0-9])\/(JavaScript|JS|Launch|EmbeddedFile|OpenAction|RichMedia|XFA)(?=[^A-Za-z0-9]|$)/i;

/**
 * Detecta JavaScript embebido, archivos adjuntos, acciones automáticas o
 * formularios XFA. No reemplaza un antivirus, pero bloquea los vectores más
 * comunes de PDFs maliciosos sin agregar una dependencia externa.
 */
export function hasDangerousPdfContent(buf: Uint8Array): boolean {
  if (buf.length === 0) return false;
  const text = new TextDecoder('latin1').decode(buf);
  return ACTIVE_PDF_TOKEN.test(text);
}

/**
 * Devuelve un mensaje de error si el archivo no es apto, o null si es válido.
 */
export function validateDocumentBuffer(buf: Uint8Array, mime: string): string | null {
  if (!validateMagicBytes(buf, mime)) return 'El archivo no es válido';
  if (mime === 'application/pdf' && hasDangerousPdfContent(buf)) {
    return 'El PDF contiene contenido activo no permitido. Subilo como imagen o generá un PDF sin formularios.';
  }
  return null;
}
