import type { SupabaseClient } from '@supabase/supabase-js';

type PrivateBucket = 'delivery-proofs' | 'service-photos';

export function privateObjectPath(bucket: PrivateBucket, reference: string): string {
  const base = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  const url = new URL(reference);
  if (url.origin !== base.origin) throw new Error('Invalid storage origin');
  const root = `${base.pathname.replace(/\/$/, '')}/storage/v1/object/`;
  const prefixes = [`${root}public/${bucket}/`, `${root}sign/${bucket}/`];
  const prefix = prefixes.find(value => url.pathname.startsWith(value));
  if (!prefix) throw new Error('Invalid storage reference');
  const path = decodeURIComponent(url.pathname.slice(prefix.length));
  if (!path || path.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('Invalid storage path');
  }
  return path;
}

export async function signedPrivateUrl(
  db: SupabaseClient,
  bucket: PrivateBucket,
  reference: string,
): Promise<string> {
  const path = privateObjectPath(bucket, reference);
  const { data, error } = await db.storage.from(bucket).createSignedUrl(path, 3600);
  if (error || !data?.signedUrl) throw error ?? new Error('Could not sign storage URL');
  return data.signedUrl;
}

export async function signOrderProofs<T extends { payment_proof_url?: string | null; delivery_photo_url?: string | null }>(
  db: SupabaseClient,
  order: T,
): Promise<T> {
  const result = { ...order };
  if (result.payment_proof_url) result.payment_proof_url = await signedPrivateUrl(db, 'delivery-proofs', result.payment_proof_url);
  if (result.delivery_photo_url) result.delivery_photo_url = await signedPrivateUrl(db, 'delivery-proofs', result.delivery_photo_url);
  return result;
}

export async function signServicePhotos<T extends { photos?: string[] | null }>(
  db: SupabaseClient,
  job: T,
): Promise<T> {
  if (!job.photos?.length) return job;
  return { ...job, photos: await Promise.all(job.photos.map(url => signedPrivateUrl(db, 'service-photos', url))) };
}
