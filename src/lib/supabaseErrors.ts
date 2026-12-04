interface SupabaseErrorLike {
  code?: string | null;
  message?: string | null;
  details?: string | null;
  hint?: string | null;
}

/**
 * Detecta tablas/funciones que todavía no existen para que los crons y
 * funciones de mantenimiento puedan degradar sin romper la app.
 */
export function isMissingRelationOrFunction(error: SupabaseErrorLike | null | undefined): boolean {
  if (!error) return false;
  const text = [error.message, error.details, error.hint].filter(Boolean).join(' ').toLowerCase();
  return (
    error.code === '42P01' || // undefined_table
    error.code === '42883' || // undefined_function
    error.code === 'PGRST202' || // función no encontrada en el schema cache
    text.includes('could not find the function') ||
    text.includes('does not exist') ||
    text.includes('schema cache')
  );
}
