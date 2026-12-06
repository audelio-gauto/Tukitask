-- Exact rating timestamps are recorded only from the moment this migration is applied.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS driver_rating_at timestamptz,
  ADD COLUMN IF NOT EXISTS client_rating_at timestamptz;

ALTER TABLE public.tecnico_jobs
  ADD COLUMN IF NOT EXISTS tecnico_rating_at timestamptz,
  ADD COLUMN IF NOT EXISTS client_rating_given_at timestamptz,
  ADD COLUMN IF NOT EXISTS client_rating_given_note text;

CREATE OR REPLACE FUNCTION public.record_order_rating_time()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.driver_rating IS NOT NULL THEN NEW.driver_rating_at := now(); END IF;
    IF NEW.client_rating IS NOT NULL THEN NEW.client_rating_at := now(); END IF;
  ELSE
    IF NEW.driver_rating IS DISTINCT FROM OLD.driver_rating THEN
      NEW.driver_rating_at := CASE WHEN NEW.driver_rating IS NULL THEN NULL ELSE now() END;
    END IF;
    IF NEW.client_rating IS DISTINCT FROM OLD.client_rating THEN
      NEW.client_rating_at := CASE WHEN NEW.client_rating IS NULL THEN NULL ELSE now() END;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_order_rating_time ON public.orders;
CREATE TRIGGER trg_order_rating_time BEFORE INSERT OR UPDATE OF driver_rating, client_rating
ON public.orders FOR EACH ROW EXECUTE FUNCTION public.record_order_rating_time();

CREATE OR REPLACE FUNCTION public.record_job_rating_time()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.tecnico_rating IS NOT NULL THEN NEW.tecnico_rating_at := now(); END IF;
    IF NEW.client_rating_given IS NOT NULL THEN NEW.client_rating_given_at := now(); END IF;
  ELSE
    IF NEW.tecnico_rating IS DISTINCT FROM OLD.tecnico_rating THEN
      NEW.tecnico_rating_at := CASE WHEN NEW.tecnico_rating IS NULL THEN NULL ELSE now() END;
    END IF;
    IF NEW.client_rating_given IS DISTINCT FROM OLD.client_rating_given THEN
      NEW.client_rating_given_at := CASE WHEN NEW.client_rating_given IS NULL THEN NULL ELSE now() END;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_job_rating_time ON public.tecnico_jobs;
CREATE TRIGGER trg_job_rating_time BEFORE INSERT OR UPDATE OF tecnico_rating, client_rating_given
ON public.tecnico_jobs FOR EACH ROW EXECUTE FUNCTION public.record_job_rating_time();

CREATE INDEX IF NOT EXISTS idx_orders_driver_rating_present ON public.orders (COALESCE(driver_rating_at, completed_at) DESC NULLS LAST, (id::text || ':driver')) WHERE driver_rating IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_client_rating_present ON public.orders (COALESCE(client_rating_at, completed_at) DESC NULLS LAST, (id::text || ':order-client')) WHERE client_rating IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_jobs_tecnico_rating_present ON public.tecnico_jobs (COALESCE(tecnico_rating_at, completed_at) DESC NULLS LAST, (id::text || ':tecnico')) WHERE tecnico_rating IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_jobs_client_rating_present ON public.tecnico_jobs (COALESCE(client_rating_given_at, completed_at) DESC NULLS LAST, (id::text || ':job-client')) WHERE client_rating_given IS NOT NULL;

CREATE OR REPLACE VIEW public.admin_rating_entries AS
SELECT id::text || ':driver' AS entry_id, driver_rating::numeric AS score, driver_rating_note AS comment,
       NULLIF(lower(trim(accepted_by)), '') AS rated_email, NULLIF(lower(trim(client_email)), '') AS rater_email,
       completed_at, driver_rating_at AS rated_at, 'viaje'::text AS kind, 'driver'::text AS rated_role,
       'Cliente → conductor'::text AS context
FROM public.orders WHERE driver_rating IS NOT NULL
UNION ALL
SELECT id::text || ':order-client', client_rating::numeric, client_rating_note,
       NULLIF(lower(trim(client_email)), ''), NULLIF(lower(trim(accepted_by)), ''),
       completed_at, client_rating_at, 'viaje', 'cliente', 'Conductor → cliente'
FROM public.orders WHERE client_rating IS NOT NULL
UNION ALL
SELECT id::text || ':tecnico', tecnico_rating::numeric, tecnico_rating_note,
       NULLIF(lower(trim(tecnico_email)), ''), NULLIF(lower(trim(client_email)), ''),
       completed_at, tecnico_rating_at, 'servicio', 'tecnico', 'Cliente → técnico'
FROM public.tecnico_jobs WHERE tecnico_rating IS NOT NULL
UNION ALL
SELECT id::text || ':job-client', client_rating_given::numeric, client_rating_given_note,
       NULLIF(lower(trim(client_email)), ''), NULLIF(lower(trim(tecnico_email)), ''),
       completed_at, client_rating_given_at, 'servicio', 'cliente', 'Técnico → cliente'
FROM public.tecnico_jobs WHERE client_rating_given IS NOT NULL;

REVOKE ALL ON public.admin_rating_entries FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.admin_rating_entries TO service_role;

CREATE OR REPLACE FUNCTION public.admin_rating_summary()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE result jsonb;
BEGIN
  IF EXISTS (SELECT 1 FROM public.admin_rating_entries WHERE score NOT BETWEEN 1 AND 5) THEN
    RAISE EXCEPTION 'Se encontró una calificación inválida';
  END IF;
  WITH ratings AS MATERIALIZED (SELECT * FROM public.admin_rating_entries),
  ranked AS (
    SELECT rated_email AS email, round(avg(score), 2) AS avg, count(*) AS count,
           count(*) FILTER (WHERE score = 1) AS ones
    FROM ratings WHERE rated_email IS NOT NULL GROUP BY rated_email HAVING count(*) >= 3
  ),
  words AS (
    SELECT word, count(*) AS count
    FROM ratings CROSS JOIN LATERAL regexp_split_to_table(lower(comment), '[^[:alnum:]_áéíóúüñ]+') AS word
    WHERE score <= 2 AND comment IS NOT NULL AND char_length(word) > 3
      AND word <> ALL (ARRAY['de','la','el','en','y','a','no','se','que','es','por','con','lo','los','las','un','una','del','al','me','le','muy','fue','mi','su','te'])
    GROUP BY word HAVING count(*) >= 2 ORDER BY count(*) DESC, word LIMIT 12
  )
  SELECT jsonb_build_object(
    'stats', jsonb_build_object('totalRatings', count(*), 'oneStarCount', count(*) FILTER (WHERE score = 1),
                               'avgOverall', COALESCE(round(avg(score), 2), 0)),
    'bottom10', COALESCE((SELECT jsonb_agg(row_to_json(r)) FROM (SELECT * FROM ranked ORDER BY avg, email LIMIT 10) r), '[]'::jsonb),
    'top10', COALESCE((SELECT jsonb_agg(row_to_json(r)) FROM (SELECT * FROM ranked ORDER BY avg DESC, email LIMIT 10) r), '[]'::jsonb),
    'topKeywords', COALESCE((SELECT jsonb_agg(row_to_json(w)) FROM words w), '[]'::jsonb),
    'warnings', CASE WHEN count(*) FILTER (WHERE rated_email IS NULL) > 0
      THEN jsonb_build_array('Algunas calificaciones no tienen destinatario y no aparecen en el ranking.')
      ELSE '[]'::jsonb END
  ) INTO result FROM ratings;
  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_rating_details(
  p_page integer DEFAULT 1, p_score integer DEFAULT NULL, p_role text DEFAULT NULL,
  p_kind text DEFAULT NULL, p_search text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE result jsonb;
BEGIN
  IF EXISTS (SELECT 1 FROM public.admin_rating_entries WHERE score NOT BETWEEN 1 AND 5) THEN
    RAISE EXCEPTION 'Se encontró una calificación inválida';
  END IF;
  WITH filtered AS NOT MATERIALIZED (
    SELECT * FROM public.admin_rating_entries
    WHERE (p_score IS NULL OR score = p_score)
      AND (p_role IS NULL OR rated_role = p_role)
      AND (p_kind IS NULL OR kind = p_kind)
      AND (p_search IS NULL OR strpos(lower(COALESCE(rated_email, '') || ' ' || COALESCE(rater_email, '') || ' ' || COALESCE(comment, '')), lower(p_search)) > 0)
  ), page AS (
    SELECT * FROM filtered ORDER BY COALESCE(rated_at, completed_at) DESC NULLS LAST, entry_id
    OFFSET ((p_page::bigint - 1) * 20) LIMIT 20
  )
  SELECT jsonb_build_object('data', COALESCE((SELECT jsonb_agg(row_to_json(p) ORDER BY COALESCE(p.rated_at, p.completed_at) DESC NULLS LAST, p.entry_id) FROM page p), '[]'::jsonb),
                            'total', (SELECT count(*) FROM filtered), 'page', p_page, 'page_size', 20)
  INTO result;
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_rating_summary() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_rating_details(integer, integer, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_rating_summary() TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_rating_details(integer, integer, text, text, text) TO service_role;
