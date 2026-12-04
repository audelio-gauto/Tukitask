'use client';
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabaseClient';

interface CommissionRule {
  id: string;
  name: string;
  type: 'fixed' | 'percentage';
  value: number;
  applies_to: string;
  is_active: boolean;
}

const APPLIES_LABELS: Record<string, string> = {
  vendor: 'Vendedores',
  driver: 'Conductores',
  service: 'Servicios',
  all: 'Todos',
};

export default function ConfigComisionesPage() {
  const [rules, setRules] = useState<CommissionRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const getAccessToken = async (): Promise<string | null> => {
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.access_token) return session.access_token;

    const { data, error } = await supabase.auth.refreshSession();
    if (error) return null;
    return data.session?.access_token ?? null;
  };

  const loadRules = useCallback(async () => {
    const token = await getAccessToken();
    if (!token) {
      setNotice({ ok: false, text: 'Sesión expirada. Volvé a iniciar sesión.' });
      setLoading(false);
      return;
    }

    try {
      const res = await fetch('/api/admin/vendors/commission-rules', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = await res.json().catch(() => null) as CommissionRule[] | { error?: string } | null;
      if (!res.ok) {
        const message = body && !Array.isArray(body) ? body.error : null;
        setNotice({ ok: false, text: message || 'No se pudieron cargar las comisiones.' });
      } else if (Array.isArray(body)) {
        setRules(body);
      }
    } catch {
      setNotice({ ok: false, text: 'Error de conexión al cargar las comisiones.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRules();
  }, [loadRules]);

  const patchRule = async (id: string, patch: { is_active?: boolean; value?: number }) => {
    const token = await getAccessToken();
    if (!token) return { ok: false, error: 'Sesión expirada. Volvé a iniciar sesión.' };

    try {
      const res = await fetch('/api/admin/vendors/commission-rules', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ id, ...patch }),
      });
      if (res.ok) return { ok: true };

      const body = await res.json().catch(() => null) as { error?: string } | null;
      return { ok: false, error: body?.error || 'No se pudo guardar el cambio.' };
    } catch {
      return { ok: false, error: 'Error de conexión al guardar el cambio.' };
    }
  };

  const toggleActive = async (rule: CommissionRule) => {
    setNotice(null);
    setSaving(rule.id);
    const next = !rule.is_active;
    setRules(prev => prev.map(r => r.id === rule.id ? { ...r, is_active: next } : r));

    const result = await patchRule(rule.id, { is_active: next });
    if (!result.ok) {
      setRules(prev => prev.map(r => r.id === rule.id ? { ...r, is_active: rule.is_active } : r));
      setNotice({ ok: false, text: result.error || 'No se pudo guardar el cambio.' });
    } else {
      setNotice({ ok: true, text: next ? 'Comisión activada.' : 'Comisión desactivada.' });
    }
    setSaving(null);
  };

  const updateValue = (rule: CommissionRule, value: number) => {
    setRules(prev => prev.map(r => r.id === rule.id ? { ...r, value } : r));
  };

  const saveValue = async (rule: CommissionRule) => {
    setNotice(null);
    setSaving(rule.id);
    const result = await patchRule(rule.id, { value: rule.value });
    if (!result.ok) {
      setNotice({ ok: false, text: result.error || 'No se pudo guardar el valor.' });
      await loadRules();
    } else {
      setNotice({ ok: true, text: 'Valor guardado.' });
    }
    setSaving(null);
  };

  return (
    <div className="max-w-4xl mx-auto">
      <div className="mb-6">
        <h1 className="text-xl font-bold text-gray-900">Porcentajes de Comision</h1>
        <p className="text-gray-500 text-sm mt-0.5">Comisiones fijas y porcentuales aplicadas a vendedores.</p>
      </div>

      {/* Type legend */}
      <div className="flex gap-3 mb-6">
        <div className="flex items-center gap-2 px-3 py-1.5 bg-purple-50 border border-purple-200 rounded-lg">
          <span className="w-2 h-2 rounded-full bg-purple-400" />
          <span className="text-xs font-medium text-purple-700">Monto Fijo (Gs)</span>
        </div>
        <div className="flex items-center gap-2 px-3 py-1.5 bg-blue-50 border border-blue-200 rounded-lg">
          <span className="w-2 h-2 rounded-full bg-blue-400" />
          <span className="text-xs font-medium text-blue-700">Porcentaje (%)</span>
        </div>
      </div>

      {notice && (
        <div className={`mb-4 rounded-lg border px-3 py-2 text-sm ${
          notice.ok
            ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
            : 'border-red-200 bg-red-50 text-red-700'
        }`}>
          {notice.text}
        </div>
      )}

      {loading ? (
        <div className="text-gray-400 text-sm py-8 text-center">Cargando...</div>
      ) : rules.length === 0 ? (
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-8 text-center">
          <p className="text-sm text-gray-500">No hay reglas de comisión configuradas.</p>
          <button
            onClick={() => { setLoading(true); loadRules(); }}
            className="mt-3 text-sm font-medium text-gray-900 underline"
          >
            Reintentar
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {rules.map(rule => (
            <div key={rule.id} className={`bg-white rounded-xl border shadow-sm p-4 transition-opacity ${rule.is_active ? 'border-gray-200' : 'border-gray-100 opacity-60'}`}>
              <div className="flex items-center gap-4">
                {/* Type badge */}
                <span className={`flex-shrink-0 px-2.5 py-1 rounded-lg text-xs font-semibold ${
                  rule.type === 'fixed' ? 'bg-purple-100 text-purple-700' : 'bg-blue-100 text-blue-700'
                }`}>
                  {rule.type === 'fixed' ? 'FIJO' : '%'}
                </span>

                {/* Name + scope */}
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-semibold text-gray-900">{rule.name}</div>
                  <div className="text-xs text-gray-400 mt-0.5">
                    Aplica a: <span className="font-medium text-gray-600">{APPLIES_LABELS[rule.applies_to] ?? rule.applies_to}</span>
                  </div>
                </div>

                {/* Value input */}
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    value={rule.value}
                    min={0}
                    step={rule.type === 'fixed' ? 1000 : 0.5}
                    onChange={e => updateValue(rule, parseFloat(e.target.value) || 0)}
                    onBlur={() => saveValue(rule)}
                    disabled={saving === rule.id}
                    className="w-24 px-2 py-1.5 border border-gray-200 rounded-lg text-sm text-right focus:outline-none focus:ring-2 focus:ring-gray-900/10 disabled:opacity-50"
                  />
                  <span className="text-xs text-gray-500 w-6">{rule.type === 'fixed' ? 'Gs' : '%'}</span>
                </div>

                {/* Toggle */}
                <button
                  onClick={() => toggleActive(rule)}
                  disabled={saving === rule.id}
                  role="switch"
                  aria-checked={rule.is_active}
                  aria-label={rule.is_active ? `Desactivar ${rule.name}` : `Activar ${rule.name}`}
                  className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus:outline-none disabled:opacity-50 ${
                    rule.is_active ? 'bg-emerald-500' : 'bg-gray-200'
                  }`}
                >
                  <span className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                    rule.is_active ? 'translate-x-5' : 'translate-x-0'
                  }`} />
                </button>

                {saving === rule.id && (
                  <span className="text-xs text-gray-400">Guardando...</span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
