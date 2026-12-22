import { NextResponse } from 'next/server';
import { serverError } from '@/lib/apiError';
import { sbAdmin, getAuthUser, unauthorized } from '@/lib/apiAuth';
import { ALLOWED_IMAGE_TYPES, validateImageMagicBytes } from '@/lib/constants';
import { allowRequest } from '@/lib/rateLimit';
import { signedPrivateUrl } from '@/lib/privateStorage';

export async function POST(req: Request) {
  const user = await getAuthUser(req);
  if (!user) return unauthorized();

  // Rate limit: 30 fotos por hora por usuario
  const allowedUpload = await allowRequest(`rl:upload-service-photo:${user.id}`, 30, 3600);
  if (!allowedUpload) return NextResponse.json({ error: 'Demasiadas subidas. Intentá en unos minutos.' }, { status: 429 });

  try {
    const { base64, mimeType } = await req.json();

    if (!base64 || !mimeType) {
      return NextResponse.json({ error: 'Datos incompletos' }, { status: 400 });
    }

    if (!ALLOWED_IMAGE_TYPES.includes(mimeType as never)) {
      return NextResponse.json({ error: 'Formato no soportado. Usa JPG, PNG o WebP' }, { status: 400 });
    }

    const buffer = Buffer.from(base64, 'base64');
    if (buffer.length > 5 * 1024 * 1024) {
      return NextResponse.json({ error: 'Imagen demasiado grande (máx 5MB)' }, { status: 400 });
    }
    if (!validateImageMagicBytes(buffer, mimeType)) {
      return NextResponse.json({ error: 'El archivo no es una imagen válida' }, { status: 400 });
    }

    const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
    const fileName = `service/${user.id}/${crypto.randomUUID()}.${ext}`;

    const sb = sbAdmin();

    const { error: uploadError } = await sb.storage
      .from('service-photos')
      .upload(fileName, buffer, { contentType: mimeType, upsert: false });

    if (uploadError) {
      return serverError(uploadError);
    }

    const { data: urlData } = sb.storage.from('service-photos').getPublicUrl(fileName);
    const url = await signedPrivateUrl(sb, 'service-photos', urlData.publicUrl);
    return NextResponse.json({ url });
  } catch (error) {
    console.error('[upload-service-photo]', error);
    return NextResponse.json({ error: 'Error interno del servidor' }, { status: 500 });
  }
}
