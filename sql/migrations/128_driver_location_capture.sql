-- Keep the GPS fix time separate from the existing availability heartbeat.
ALTER TABLE public.driver_locations
  ADD COLUMN IF NOT EXISTS captured_at timestamptz,
  ADD COLUMN IF NOT EXISTS accuracy_meters double precision;
