import { NextResponse } from 'next/server';
import { sbAdmin, getAuthAdmin, unauthorized } from '@/lib/apiAuth';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DEFAULT_RULES = [
  { name: 'Comision fija por venta', type: 'fixed', value: 5000, applies_to: 'vendor', is_active: true },
  { name: 'Comision porcentual vendedor', type: 'percentage', value: 10, applies_to: 'vendor', is_active: true },
];

// GET — reglas de comisión aplicadas a vendedores
export async function GET(req: Request) {
  const admin = await getAuthAdmin(req);
  if (!admin) return unauthorized();

  const db = sbAdmin();
  const { data, error } = await db
    .from('commission_rules')
    .select('id, name, type, value, applies_to, is_active, created_at, updated_at')
    .eq('applies_to', 'vendor')
    .order('created_at');

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // Si la tabla está vacía, sembrar las reglas por defecto para que la
  // pantalla siempre tenga filas con IDs válidos que se puedan desactivar.
  if (!data || data.length === 0) {
    const { data: seeded, error: seedError } = await db
      .from('commission_rules')
      .insert(DEFAULT_RULES)
      .select('id, name, type, value, applies_to, is_active, created_at, updated_at')
      .order('created_at');

    if (seedError) return NextResponse.json({ error: seedError.message }, { status: 500 });
    return NextResponse.json(seeded ?? []);
  }

  return NextResponse.json(data);
}

// PATCH — actualiza is_active y/o value de una regla (solo admin)
export async function PATCH(req: Request) {
  const admin = await getAuthAdmin(req);
  if (!admin) return unauthorized();

  const body = await req.json().catch(() => null) as
    | { id?: string; is_active?: boolean; value?: number }
    | null;

  const id = body?.id;
  if (!id || !UUID_RE.test(id)) {
    return NextResponse.json({ error: 'id de regla inválido' }, { status: 400 });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const patch: Record<string, any> = { updated_at: new Date().toISOString() };

  if (body?.is_active !== undefined) {
    patch.is_active = Boolean(body.is_active);
  }

  if (body?.value !== undefined) {
    const value = Number(body.value);
    if (!Number.isFinite(value) || value < 0) {
      return NextResponse.json({ error: 'Valor de comisión inválido' }, { status: 400 });
    }
    patch.value = value;
  }

  if (patch.is_active === undefined && patch.value === undefined) {
    return NextResponse.json({ error: 'Nada para actualizar' }, { status: 400 });
  }

  const db = sbAdmin();
  const { data, error } = await db
    .from('commission_rules')
    .update(patch)
    .eq('id', id)
    .eq('applies_to', 'vendor')
    .select('id, name, type, value, applies_to, is_active, created_at, updated_at')
    .maybeSingle();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: 'Regla no encontrada' }, { status: 404 });

  return NextResponse.json(data);
}
