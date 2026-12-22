import { NextResponse } from 'next/server';
import { serverError } from '@/lib/apiError';
import { sbAdmin, getAuthUser, unauthorized, forbidden } from '@/lib/apiAuth';
import { ALLOWED_IMAGE_TYPES, MAX_FILE_SIZE_PHOTO, validateImageMagicBytes } from '@/lib/constants';
import { allowRequest } from '@/lib/rateLimit';
import { signedPrivateUrl } from '@/lib/privateStorage';

/**
 * POST /api/upload-delivery-photo
 * Uploads a delivery proof photo for an order.
 * Body: { order_id, base64, mimeType }
 * Returns: { url }
 */
export async function POST(req: Request) {
  const user = await getAuthUser(req);
  if (!user) return unauthorized();

  // Rate limit: 30 fotos por hora por usuario
  const allowedUpload = await allowRequest(`rl:upload-delivery-photo:${user.id}`, 30, 3600);
  if (!allowedUpload) return NextResponse.json({ error: 'Demasiadas subidas. Intentá en unos minutos.' }, { status: 429 });

  try {
    const { order_id, base64, mimeType } = await req.json() as { order_id: string; base64: string; mimeType: string };
    if (!order_id || !base64 || !mimeType) {
      return NextResponse.json({ error: 'order_id, base64, mimeType son requeridos' }, { status: 400 });
    }

    if (!ALLOWED_IMAGE_TYPES.includes(mimeType as never)) {
      return NextResponse.json({ error: 'Formato no soportado. Usa JPG, PNG o WebP' }, { status: 400 });
    }

    const buffer = Buffer.from(base64, 'base64');
    if (buffer.length > MAX_FILE_SIZE_PHOTO) {
      return NextResponse.json({ error: 'Imagen demasiado grande (máx 2MB)' }, { status: 400 });
    }

    if (!validateImageMagicBytes(buffer, mimeType)) {
      return NextResponse.json({ error: 'El archivo no es una imagen válida' }, { status: 400 });
    }

    const db = sbAdmin();

    // Verify the driver owns this order
    const { data: order } = await db
      .from('orders')
      .select('accepted_by')
      .eq('id', order_id)
      .single();
    if (!order) return NextResponse.json({ error: 'Pedido no encontrado' }, { status: 404 });
    if (order.accepted_by?.toLowerCase() !== user.email) return forbidden('Not your order');

    const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
    const fileName = `${order_id}.${ext}`;

    const { error: uploadError } = await db.storage
      .from('delivery-proofs')
      .upload(fileName, buffer, { contentType: mimeType, upsert: true });

    if (uploadError) {
      return serverError(uploadError);
    }

    const { data: urlData } = db.storage.from('delivery-proofs').getPublicUrl(fileName);
    const photoUrl = urlData.publicUrl;
    const signedUrl = await signedPrivateUrl(db, 'delivery-proofs', photoUrl);

    // Save URL to order record
    const { error: updateError } = await db.from('orders').update({ delivery_photo_url: photoUrl }).eq('id', order_id);
    if (updateError) return serverError(updateError);

    return NextResponse.json({ url: signedUrl });
  } catch (e) {
    return NextResponse.json({ error: 'Error interno del servidor' }, { status: 500 });
  }
}
