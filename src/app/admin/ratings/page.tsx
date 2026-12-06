'use client';

import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabaseClient';
import { Icon } from '@/components/Icon';

interface RatingEntry {
  email: string;
  avg: number;
  count: number;
  ones: number;
}

interface RatingData {
  bottom10: RatingEntry[];
  top10: RatingEntry[];
  stats: { totalRatings: number; oneStarCount: number; avgOverall: number };
  topKeywords: { word: string; count: number }[];
  warnings: string[];
}

interface RatingDetail {
  entry_id: string;
  score: number;
  comment: string | null;
  rated_email: string | null;
  rater_email: string | null;
  completed_at: string | null;
  rated_at: string | null;
  context: string;
}

interface RatingPage {
  data: RatingDetail[];
  total: number;
  page: number;
  page_size: number;
}

function Stars({ score }: { score: number }) {
  return (
    <span className="inline-flex items-center gap-0.5">
      {[1, 2, 3, 4, 5].map(s => (
        <svg key={s} className={`w-3 h-3 ${s <= Math.round(score) ? 'text-[#F5C518]' : 'text-gray-300'}`}
          fill="currentColor" viewBox="0 0 20 20">
          <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
        </svg>
      ))}
    </span>
  );
}

export default function RatingsDashboardPage() {
  const [data, setData] = useState<RatingData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [viewMode, setViewMode] = useState<'bottom' | 'top'>('bottom');
  const [ratingsPage, setRatingsPage] = useState<RatingPage | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(true);
  const [detailsError, setDetailsError] = useState('');
  const [retry, setRetry] = useState(0);
  const [page, setPage] = useState(1);
  const [score, setScore] = useState('');
  const [role, setRole] = useState('');
  const [kind, setKind] = useState('');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch('/api/admin/ratings?mode=summary', {
        headers: { Authorization: `Bearer ${session?.access_token || ''}` },
        cache: 'no-store',
      });
      const json = await res.json();
      if (!res.ok) throw new Error(typeof json?.error === 'string' ? json.error : 'No se pudieron cargar las calificaciones.');
      if (!Array.isArray(json?.bottom10) || !Array.isArray(json?.top10)
        || !Array.isArray(json?.topKeywords) || !Array.isArray(json?.warnings)
        || typeof json?.stats?.totalRatings !== 'number' || typeof json?.stats?.oneStarCount !== 'number'
        || typeof json?.stats?.avgOverall !== 'number') throw new Error('La respuesta de calificaciones no es válida.');
      setData(json);
    } catch (err) {
      console.error('[admin/ratings] Error al actualizar:', err);
      setError(err instanceof Error ? err.message : 'No se pudieron cargar las calificaciones.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setPage(1);
      setDebouncedSearch(search.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ mode: 'details', page: String(page) });
    if (score) params.set('score', score);
    if (role) params.set('role', role);
    if (kind) params.set('kind', kind);
    if (debouncedSearch) params.set('search', debouncedSearch);
    setDetailsLoading(true);
    setDetailsError('');
    setRatingsPage(null);
    (async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (controller.signal.aborted) return;
        const res = await fetch(`/api/admin/ratings?${params}`, {
          headers: { Authorization: `Bearer ${session?.access_token || ''}` },
          cache: 'no-store',
          signal: controller.signal,
        });
        const json = await res.json();
        if (!res.ok) throw new Error(typeof json?.error === 'string' ? json.error : 'No se pudieron cargar las calificaciones.');
        if (!Array.isArray(json?.data) || !Number.isInteger(json?.total) || json.total < 0
          || json.page !== page || json.page_size !== 20) throw new Error('La respuesta de calificaciones no es válida.');
        if (controller.signal.aborted) return;
        const lastPage = Math.max(1, Math.ceil(json.total / json.page_size));
        if (page > lastPage) { setPage(lastPage); return; }
        setRatingsPage(json);
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error('[admin/ratings] Error al cargar detalle:', err);
        setDetailsError(err instanceof Error ? err.message : 'No se pudieron cargar las calificaciones.');
      } finally {
        if (!controller.signal.aborted) setDetailsLoading(false);
      }
    })();
    return () => controller.abort();
  }, [page, score, role, kind, debouncedSearch, retry]);

  if (loading) return (
    <div className="flex items-center justify-center h-64">
      <div className="w-8 h-8 border-4 border-[#F5C518] border-t-transparent rounded-full animate-spin" />
    </div>
  );

  if (error) return (
    <div role="alert" className="p-4 bg-red-50 border border-red-200 rounded-lg text-red-700 text-sm">
      <p>{error}</p>
      <button type="button" onClick={() => { void load(); }} className="mt-2 font-semibold underline">Reintentar</button>
    </div>
  );

  if (!data) return null;

  const displayList = viewMode === 'bottom' ? data.bottom10 : data.top10;
  const lastPage = Math.max(1, Math.ceil((ratingsPage?.total ?? 0) / 20));

  return (
    <div className="max-w-5xl mx-auto">
      {/* Header */}
      <div className="flex items-center gap-3 mb-6">
        <div className="w-9 h-9 rounded-lg bg-yellow-100 flex items-center justify-center">
          <Icon name="star" size={18} />
        </div>
        <div>
          <h1 className="text-xl font-bold text-gray-900">Dashboard de Calificaciones</h1>
          <p className="text-sm text-gray-500">Historial de viajes y servicios · mínimo 3 calificaciones para aparecer en el ranking</p>
          <p className="text-xs text-gray-500 mt-1">Las calificaciones antiguas pueden mostrar solo la fecha de finalización.</p>
        </div>
      </div>

      {data.warnings.map(warning => (
        <p key={warning} className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">{warning}</p>
      ))}

      {/* Stats */}
      <div className="grid grid-cols-3 gap-4 mb-6">
        <div className="bg-white rounded-lg border border-gray-200 shadow-sm p-4 text-center">
          <p className="text-2xl font-bold text-gray-900">{data.stats.totalRatings}</p>
          <p className="text-xs text-gray-500 mt-1">Calificaciones totales</p>
        </div>
        <div className="bg-white rounded-lg border border-gray-200 shadow-sm p-4 text-center">
          <div className="flex items-center justify-center gap-1 mb-1">
            <p className="text-2xl font-bold text-gray-900">{data.stats.avgOverall}</p>
            <Stars score={data.stats.avgOverall} />
          </div>
          <p className="text-xs text-gray-500">Promedio general</p>
        </div>
        <div className="bg-white rounded-lg border border-gray-200 shadow-sm p-4 text-center">
          <p className="text-2xl font-bold text-red-600">{data.stats.oneStarCount}</p>
          <p className="text-xs text-gray-500 mt-1">Calificaciones de 1 ★</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Ranking table */}
        <div className="lg:col-span-2 space-y-4">
          <div className="bg-white rounded-lg border border-gray-200 shadow-sm p-5">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-semibold text-gray-700">Ranking de Usuarios</h2>
              <div className="flex rounded-lg overflow-hidden border border-gray-200 text-xs">
                <button
                  onClick={() => setViewMode('bottom')}
                  className={`px-3 py-1.5 font-semibold transition-colors ${viewMode === 'bottom' ? 'bg-red-500 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}
                >
                  Peor calificados
                </button>
                <button
                  onClick={() => setViewMode('top')}
                  className={`px-3 py-1.5 font-semibold transition-colors ${viewMode === 'top' ? 'bg-green-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}
                >
                  Mejor calificados
                </button>
              </div>
            </div>

            {displayList.length === 0 ? (
              <p className="text-gray-400 text-sm text-center py-8">Sin datos suficientes</p>
            ) : (
              <div className="space-y-2">
                {displayList.map((e, i) => (
                  <div key={e.email} className="flex items-center gap-3 py-2.5 px-3 rounded-lg bg-gray-50 border border-gray-100">
                    <span className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0 ${
                      viewMode === 'bottom'
                        ? (i === 0 ? 'bg-red-500 text-white' : 'bg-red-100 text-red-700')
                        : (i === 0 ? 'bg-green-500 text-white' : 'bg-green-100 text-green-700')
                    }`}>{i + 1}</span>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-gray-800 truncate">{e.email}</p>
                      <div className="flex items-center gap-2 mt-0.5">
                        <Stars score={e.avg} />
                        <span className="text-xs text-gray-500">{e.avg} · {e.count} calificaciones</span>
                        {e.ones > 0 && (
                          <span className="text-xs text-red-500 font-medium">{e.ones} × ★</span>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Rating detail */}
          <div className="bg-white rounded-lg border border-gray-200 shadow-sm p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <h2 className="text-sm font-semibold text-gray-700">Calificaciones registradas</h2>
              </div>
              <p className="text-xs text-gray-500 mb-4">Ordenadas por fecha de calificación; si no está disponible, por finalización.</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4 text-xs text-gray-700">
                <label>Buscar correo o comentario
                  <input value={search} maxLength={100} onChange={event => setSearch(event.target.value)} placeholder="Correo o comentario"
                    className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-2 py-2 text-gray-900" />
                </label>
                <label>Estrellas
                  <select value={score} onChange={event => { setScore(event.target.value); setPage(1); }} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-2 py-2 text-gray-900">
                    <option value="">Todas</option>
                    {[1, 2, 3, 4, 5].map(value => <option key={value} value={value}>{value} ★</option>)}
                  </select>
                </label>
                <label>Rol calificado
                  <select value={role} onChange={event => { setRole(event.target.value); setPage(1); }} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-2 py-2 text-gray-900">
                    <option value="">Todos</option><option value="driver">Conductor</option><option value="tecnico">Técnico</option><option value="cliente">Cliente</option>
                  </select>
                </label>
                <label>Tipo
                  <select value={kind} onChange={event => { setKind(event.target.value); setPage(1); }} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-2 py-2 text-gray-900">
                    <option value="">Todos</option><option value="viaje">Viaje</option><option value="servicio">Servicio</option>
                  </select>
                </label>
              </div>
              {detailsLoading ? (
                <p className="text-gray-500 text-sm text-center py-6" role="status">Cargando calificaciones…</p>
              ) : detailsError ? (
                <div role="alert" className="text-red-700 text-sm py-4">{detailsError}{' '}
                  <button type="button" className="font-semibold underline" onClick={() => setRetry(value => value + 1)}>Reintentar</button>
                </div>
              ) : !ratingsPage?.data.length ? (
                <p className="text-gray-400 text-sm text-center py-6">No hay calificaciones para estos filtros.</p>
              ) : (
              <div className="space-y-2">
                {ratingsPage.data.map(r => (
                  <div key={r.entry_id} className="py-2.5 px-3 rounded-lg bg-gray-50 border border-gray-100">
                    <div className="flex items-center justify-between mb-1">
                      <p className="text-xs font-semibold text-gray-700 truncate max-w-[200px]">{r.rated_email || 'Destinatario no disponible'}</p>
                      <span className="text-xs text-gray-500">
                        {r.rated_at && Number.isFinite(Date.parse(r.rated_at))
                          ? `Calificado: ${new Date(r.rated_at).toLocaleDateString('es-PY')}`
                          : r.completed_at && Number.isFinite(Date.parse(r.completed_at))
                          ? `Finalizado: ${new Date(r.completed_at).toLocaleDateString('es-PY')}`
                          : 'Fecha no disponible'}
                      </span>
                    </div>
                    <p className="text-xs text-gray-600">{r.context} · {r.score} ★</p>
                    {r.comment && (
                      <p className="text-xs text-gray-600 italic">&ldquo;{r.comment}&rdquo;</p>
                    )}
                    <p className="text-[10px] text-gray-500 mt-1">por: {r.rater_email || 'Usuario no disponible'}</p>
                  </div>
                ))}
              </div>
              )}
              {ratingsPage && !detailsLoading && !detailsError && (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-gray-600">
                  <span>{ratingsPage.total} resultados · Página {ratingsPage.total ? page : 0} de {ratingsPage.total ? lastPage : 0}</span>
                  <div className="flex gap-2">
                    <button type="button" disabled={page <= 1} onClick={() => setPage(value => value - 1)} className="rounded-lg border border-gray-300 px-3 py-2 disabled:opacity-40">Anterior</button>
                    <button type="button" disabled={page >= lastPage} onClick={() => setPage(value => value + 1)} className="rounded-lg border border-gray-300 px-3 py-2 disabled:opacity-40">Siguiente</button>
                  </div>
                </div>
              )}
          </div>
        </div>

        {/* Keywords */}
        <div className="space-y-4">
          <div className="bg-white rounded-lg border border-gray-200 shadow-sm p-5">
            <h2 className="text-sm font-semibold text-gray-700 mb-4">Palabras en malas reseñas</h2>
            {data.topKeywords.length === 0 ? (
              <p className="text-gray-400 text-sm text-center py-6">Sin palabras repetidas en comentarios negativos</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {data.topKeywords.map(kw => {
                  const maxCount = data.topKeywords[0]?.count || 1;
                  const size = 0.7 + (kw.count / maxCount) * 0.6;
                  return (
                    <span
                      key={kw.word}
                      className="px-2 py-1 rounded-full bg-red-50 text-red-700 border border-red-200 font-medium"
                      style={{ fontSize: `${size}rem` }}
                      title={`${kw.count} apariciones`}
                    >
                      {kw.word}
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
