import { NextResponse } from 'next/server';
import { serverError } from '@/lib/apiError';
import { isCronAuthorized } from '@/lib/cronAuth';
import { createClient, SupabaseClient } from '@supabase/supabase-js';

// Lazy proxy — createClient is only called on first request, never at build time
let _sb: SupabaseClient | null = null;
const sb = new Proxy({} as SupabaseClient, {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  get(_t, p) { _sb ??= createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!); return (_sb as any)[p]; },
});

export async function GET(req: Request) {
  if (!isCronAuthorized(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    // Llamar a la función PostgreSQL que hace toda la limpieza atómica
    const { data, error } = await sb.rpc('fn_cleanup_stale_data');

    if (error) {
      console.error('[cron/cleanup] DB error:', error.message);
      return serverError(error);
    }

    const result = data as {
      driver_feed_deleted:   number;
      tecnico_feed_deleted:  number;
      notifications_deleted: number;
      offers_deleted:        number;
      executed_at:           string;
    };

    console.log('[cron/cleanup] Completado:', result);

    return NextResponse.json({
      ok: true,
      summary: {
        driver_feed_deleted:   result.driver_feed_deleted,
        tecnico_feed_deleted:  result.tecnico_feed_deleted,
        notifications_deleted: result.notifications_deleted,
        offers_deleted:        result.offers_deleted,
        executed_at:           result.executed_at,
      },
    });
  } catch (err) {
    console.error('[cron/cleanup] Error inesperado:', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
