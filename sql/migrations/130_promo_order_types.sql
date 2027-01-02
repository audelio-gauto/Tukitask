-- Add Remis as a supported promo applicability type.
ALTER TABLE public.promo_codes
  DROP CONSTRAINT IF EXISTS promo_codes_applicable_to_check;

ALTER TABLE public.promo_codes
  ADD CONSTRAINT promo_codes_applicable_to_check
  CHECK (applicable_to IN ('all', 'envio', 'viaje', 'tecnico'));
