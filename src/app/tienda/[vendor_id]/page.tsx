import type { Metadata } from 'next';
import { createClient } from '@supabase/supabase-js';
import Storefront from './Storefront';
import { GET as getVerification } from '@/app/api/tienda/vendor-verification/route';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ vendor_id: string }> }): Promise<Metadata> {
  const { vendor_id: vendorId } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(vendorId)) return {};
  try {
    const signal = AbortSignal.timeout(5000);
    const verification = await Promise.race([
      getVerification(new Request(`https://localhost/api/tienda/vendor-verification?vendor_id=${encodeURIComponent(vendorId)}`)),
      new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new Error('Tiempo agotado al consultar la verificación')), { once: true })),
    ]);
    if (!verification.ok) throw new Error('No se pudo consultar la verificación de la tienda');
    if ((await verification.json()).blocked !== false) return {};
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !key) throw new Error('Falta configuración pública de Supabase');
    const db = createClient(url, key, { auth: { persistSession: false } });
    const { data, error } = await db.from('store_configs').select('config').eq('vendor_id', vendorId).abortSignal(signal).maybeSingle();
    if (error) throw error;
    const config = data?.config;
    if (!config || typeof config !== 'object') return {};
    const clean = (value: unknown, limit: number) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, limit) : '';
    const title = clean(config.seoTitle, 60) || clean(config.storeName, 60) || 'Tienda';
    const description = clean(config.seoDescription, 160) || clean(config.heroDescription, 160) || 'Conocé los productos de esta tienda en TukiMarket.';
    return { title, description, openGraph: { title, description, type: 'website' }, twitter: { card: 'summary', title, description } };
  } catch (error) {
    console.error('No se pudieron cargar los metadatos de la tienda:', error);
    return {};
  }
}

export default function VendorStorePage() {
  return <Storefront />;
}
