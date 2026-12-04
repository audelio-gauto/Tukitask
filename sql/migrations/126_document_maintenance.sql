-- 126: Mantenimiento automático de documentos KYC
--
-- 1. Registra las URLs firmadas emitidas para poder limpiar archivos que
--    quedaron huérfanos si el usuario nunca completó la subida.
-- 2. Expone un listado paginado de dueños con documentos aprobados vencidos
--    para que el cron recalcule verificaciones sin recorrer toda la tabla.
--
-- Idempotente: se puede volver a ejecutar sin perder datos.

CREATE TABLE IF NOT EXISTS public.document_upload_intents (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  path         TEXT NOT NULL UNIQUE,
  driver_email TEXT NOT NULL,
  role         TEXT NOT NULL CHECK (role IN ('driver', 'tecnico', 'client', 'vendedor')),
  doc_type     TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_document_upload_intents_created_at
  ON public.document_upload_intents (created_at);

ALTER TABLE public.document_upload_intents ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'document_upload_intents'
      AND policyname = 'document_upload_intents_service_role'
  ) THEN
    CREATE POLICY "document_upload_intents_service_role"
      ON public.document_upload_intents
      FOR ALL
      TO service_role
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.document_upload_intents TO service_role;
REVOKE ALL ON public.document_upload_intents FROM anon, authenticated;

CREATE INDEX IF NOT EXISTS idx_driver_documents_approved_expiry
  ON public.driver_documents (status, expires_at)
  WHERE status = 'approved' AND expires_at IS NOT NULL;

CREATE OR REPLACE FUNCTION public.get_expired_document_owners(
  p_cursor_email TEXT DEFAULT '',
  p_cursor_role  TEXT DEFAULT '',
  p_limit        INT  DEFAULT 200
)
RETURNS TABLE (driver_email TEXT, drole TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT DISTINCT dd.driver_email, dd.role AS drole
  FROM public.driver_documents dd
  WHERE dd.status = 'approved'
    AND dd.expires_at IS NOT NULL
    AND dd.expires_at <= now()
    -- En driver/técnico/cliente sólo dueños que todavía figuran verificados:
    -- una vez corregidos dejan de aparecer y no se reprocesa todo el historial.
    -- Vendedor se incluye por rol porque users no tiene un flag is_active
    -- consistente entre entornos; sus documentos normalmente no vencen.
    AND (
      (dd.role = 'driver' AND EXISTS (
        SELECT 1 FROM public.driver_profiles dp
        WHERE dp.email = dd.driver_email
          AND (dp.verified IS TRUE OR dp.verification_status = 'verified')
      ))
      OR (dd.role = 'tecnico' AND EXISTS (
        SELECT 1 FROM public.tecnico_settings ts
        WHERE ts.email = dd.driver_email
          AND (ts.verified IS TRUE OR ts.verification_status = 'verified')
      ))
      OR (dd.role = 'client' AND EXISTS (
        SELECT 1 FROM public.client_profiles cp
        WHERE cp.email = dd.driver_email AND cp.is_verified IS TRUE
      ))
      OR (dd.role = 'vendedor' AND EXISTS (
        SELECT 1 FROM public.users u
        WHERE u.email = dd.driver_email
          AND u.role = 'vendedor'
      ))
    )
    AND (
      p_cursor_email = ''
      OR dd.driver_email > p_cursor_email
      OR (dd.driver_email = p_cursor_email AND dd.role > p_cursor_role)
    )
  ORDER BY dd.driver_email ASC, dd.role ASC
  LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 200), 500));
$$;

REVOKE ALL ON FUNCTION public.get_expired_document_owners(TEXT, TEXT, INT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_expired_document_owners(TEXT, TEXT, INT) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_expired_document_owners(TEXT, TEXT, INT) TO service_role;

COMMENT ON TABLE public.document_upload_intents IS
  'Uploads directos pendientes de completar. El cron borra archivos huérfanos y registros viejos.';
