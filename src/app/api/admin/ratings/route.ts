import { NextResponse } from 'next/server';
import { sbAdmin, getAuthAdmin, unauthorized } from '@/lib/apiAuth';

type Score = number | string | null;
type OrderRow = {
  id: string;
  client_email: string | null;
  accepted_by: string | null;
  driver_rating: Score;
  driver_rating_note: string | null;
  client_rating: Score;
  client_rating_note: string | null;
  completed_at: string | null;
};
type JobRow = {
  id: string;
  client_email: string | null;
  tecnico_email: string | null;
  tecnico_rating: Score;
  tecnico_rating_note: string | null;
  client_rating_given: Score;
  client_rating_given_note?: string | null;
  completed_at: string | null;
};
type Rating = {
  entry_id: string;
  score: number;
  comment: string | null;
  rated_email: string | null;
  rater_email: string | null;
  completed_at: string | null;
  rated_at: string | null;
  kind: 'viaje' | 'servicio';
  rated_role: 'driver' | 'tecnico' | 'cliente';
  context: string;
};
type Page<T> = { data: T[] | null; error: unknown; count: number | null };

const PAGE_SIZE = 1000;

async function loadAll<T>(getPage: (offset: number) => PromiseLike<Page<T>>): Promise<T[]> {
  const rows: T[] = [];
  let total: number | null = null;
  do {
    const page = await getPage(rows.length);
    if (page.error) throw page.error;
    if (page.count == null || page.data == null) throw new Error('La consulta de calificaciones no devolvió un resultado completo');
    if (total === null) total = page.count;
    if (page.data.length === 0 && rows.length < total) throw new Error('La paginación de calificaciones quedó incompleta');
    rows.push(...page.data);
  } while (rows.length < total);
  return rows;
}

export async function GET(req: Request) {
  const admin = await getAuthAdmin(req);
  if (!admin) return unauthorized();

  try {
    const db = sbAdmin();
    const params = new URL(req.url).searchParams;
    const mode = params.get('mode');
    if (mode && mode !== 'summary' && mode !== 'details') {
      return NextResponse.json({ error: 'Modo inválido.' }, { status: 400 });
    }
    const rawPage = params.get('page') ?? '1';
    const page = Number(rawPage);
    const score = params.get('score') || null;
    const role = params.get('role') || null;
    const kind = params.get('kind') || null;
    const search = (params.get('search') || '').trim();
    if (!/^[1-9]\d*$/.test(rawPage) || !Number.isSafeInteger(page) || page > 100000000
      || (score !== null && !['1', '2', '3', '4', '5'].includes(score))
      || (role !== null && !['driver', 'tecnico', 'cliente'].includes(role))
      || (kind !== null && !['viaje', 'servicio'].includes(kind)) || search.length > 100) {
      return NextResponse.json({ error: 'Filtros inválidos.' }, { status: 400 });
    }
    let legacyMode = false;
    if (mode) {
      const { data, error } = mode === 'summary'
        ? await db.rpc('admin_rating_summary')
        : await db.rpc('admin_rating_details', {
          p_page: page, p_score: score === null ? null : Number(score),
          p_role: role, p_kind: kind, p_search: search || null,
        });
      if (!error) {
        if (!data || typeof data !== 'object') throw new Error('Respuesta inválida de calificaciones');
        return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } });
      }
      if (error.code !== 'PGRST202') throw error;
      console.warn('[admin/ratings] La migración del dashboard aún no está disponible:', error);
      legacyMode = true;
    }
    // Older databases may not have the optional technician-to-client comment column.
    const commentProbe = await db.from('tecnico_jobs').select('client_rating_given_note').limit(1);
    let hasClientJobNote = true;
    if (commentProbe.error) {
      const { code, message } = commentProbe.error;
      if ((code !== '42703' && code !== 'PGRST204') || !message?.includes('client_rating_given_note')) throw commentProbe.error;
      console.warn('[admin/ratings] Comentarios de técnicos a clientes no disponibles:', commentProbe.error);
      hasClientJobNote = false;
    }

    const [orders, jobs] = await Promise.all([
      loadAll<OrderRow>(offset => db.from('orders')
        .select('id, client_email, accepted_by, driver_rating, driver_rating_note, client_rating, client_rating_note, completed_at', { count: 'exact' })
        .or('driver_rating.not.is.null,client_rating.not.is.null')
        .order('id')
        .range(offset, offset + PAGE_SIZE - 1)),
      loadAll<JobRow>(offset => db.from('tecnico_jobs')
        .select(`id, client_email, tecnico_email, tecnico_rating, tecnico_rating_note, client_rating_given, completed_at${hasClientJobNote ? ', client_rating_given_note' : ''}`, { count: 'exact' })
        .or('tecnico_rating.not.is.null,client_rating_given.not.is.null')
        .order('id')
        .range(offset, offset + PAGE_SIZE - 1)),
    ]);

    const ratings: Rating[] = [];
    function addRating(score: Score, comment: string | null | undefined, rated: string | null, rater: string | null, completedAt: string | null, context: string, entryId: string, ratingKind: Rating['kind'], ratedRole: Rating['rated_role']) {
      if (score == null) return;
      const value = Number(score);
      if (!Number.isFinite(value) || value < 1 || value > 5) throw new Error('Se encontró una calificación inválida');
      ratings.push({
        entry_id: entryId,
        score: value,
        comment: comment ?? null,
        rated_email: rated?.trim().toLowerCase() || null,
        rater_email: rater?.trim().toLowerCase() || null,
        completed_at: completedAt,
        rated_at: null,
        kind: ratingKind,
        rated_role: ratedRole,
        context,
      });
    }
    for (const order of orders) {
      addRating(order.driver_rating, order.driver_rating_note, order.accepted_by, order.client_email, order.completed_at, 'Cliente → conductor', `${order.id}:driver`, 'viaje', 'driver');
      addRating(order.client_rating, order.client_rating_note, order.client_email, order.accepted_by, order.completed_at, 'Conductor → cliente', `${order.id}:order-client`, 'viaje', 'cliente');
    }
    for (const job of jobs) {
      addRating(job.tecnico_rating, job.tecnico_rating_note, job.tecnico_email, job.client_email, job.completed_at, 'Cliente → técnico', `${job.id}:tecnico`, 'servicio', 'tecnico');
      addRating(job.client_rating_given, job.client_rating_given_note, job.client_email, job.tecnico_email, job.completed_at, 'Técnico → cliente', `${job.id}:job-client`, 'servicio', 'cliente');
    }

    const byUser = new Map<string, { sum: number; count: number; ones: number }>();
    for (const rating of ratings) {
      if (!rating.rated_email) continue;
      const entry = byUser.get(rating.rated_email) ?? { sum: 0, count: 0, ones: 0 };
      entry.sum += rating.score;
      entry.count++;
      if (rating.score === 1) entry.ones++;
      byUser.set(rating.rated_email, entry);
    }
    const ranked = Array.from(byUser.entries())
      .filter(([, entry]) => entry.count >= 3)
      .map(([email, entry]) => ({
        email,
        avg: Number((entry.sum / entry.count).toFixed(2)),
        count: entry.count,
        ones: entry.ones,
      }));

    const totalRatings = ratings.length;
    const oneStarCount = ratings.filter(rating => rating.score === 1).length;
    const avgOverall = totalRatings
      ? Number((ratings.reduce((sum, rating) => sum + rating.score, 0) / totalRatings).toFixed(2))
      : 0;
    const ordered = [...ratings].sort((a, b) => {
      const aTime = a.completed_at ? Date.parse(a.completed_at) : NaN;
      const bTime = b.completed_at ? Date.parse(b.completed_at) : NaN;
      return (Number.isFinite(bTime) ? bTime : -Infinity) - (Number.isFinite(aTime) ? aTime : -Infinity)
        || a.entry_id.localeCompare(b.entry_id);
    });

    if (mode === 'details') {
      const query = search.toLowerCase();
      const filtered = ordered.filter(rating =>
        (!score || rating.score === Number(score))
        && (!role || rating.rated_role === role)
        && (!kind || rating.kind === kind)
        && (!query || `${rating.rated_email ?? ''} ${rating.rater_email ?? ''} ${rating.comment ?? ''}`.toLowerCase().includes(query)));
      return NextResponse.json({
        data: filtered.slice((page - 1) * 20, page * 20),
        total: filtered.length,
        page,
        page_size: 20,
      }, { headers: { 'Cache-Control': 'no-store' } });
    }

    const stopWords = new Set(['de', 'la', 'el', 'en', 'y', 'a', 'no', 'se', 'que', 'es', 'por', 'con', 'lo', 'los', 'las', 'un', 'una', 'del', 'al', 'me', 'le', 'muy', 'fue', 'mi', 'su', 'te']);
    const wordFreq = new Map<string, number>();
    for (const rating of ratings) {
      if (rating.score > 2 || !rating.comment) continue;
      const words = rating.comment.toLowerCase().replace(/[^\w\sáéíóúüñ]/g, ' ').split(/\s+/);
      for (const word of words) {
        if (word.length > 3 && !stopWords.has(word)) wordFreq.set(word, (wordFreq.get(word) ?? 0) + 1);
      }
    }
    const topKeywords = Array.from(wordFreq.entries())
      .filter(([, count]) => count >= 2)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([word, count]) => ({ word, count }));

    return NextResponse.json({
      bottom10: [...ranked].sort((a, b) => a.avg - b.avg).slice(0, 10),
      top10: [...ranked].sort((a, b) => b.avg - a.avg).slice(0, 10),
      recent_ratings: ordered.slice(0, 20),
      recent_ones: ordered.filter(rating => rating.score === 1).slice(0, 20),
      stats: { totalRatings, oneStarCount, avgOverall },
      topKeywords,
      warnings: [
        ...(legacyMode ? ['La paginación funciona en modo compatible. Aplicá la migración 127 para registrar fechas nuevas y optimizar las consultas.'] : []),
        ...(!hasClientJobNote && jobs.some(job => job.client_rating_given != null)
          ? ['Los comentarios de técnicos a clientes no están disponibles en esta base de datos.'] : []),
        ...(ratings.some(rating => !rating.rated_email)
          ? ['Algunas calificaciones no tienen destinatario y no aparecen en el ranking.'] : []),
      ],
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[admin/ratings] No se pudieron cargar las calificaciones:', error);
    return NextResponse.json({ error: 'No se pudieron cargar las calificaciones. Intentá nuevamente.' }, { status: 500 });
  }
}
