-- One immediate service per driver, with atomic cross-order offer expiration.
CREATE OR REPLACE FUNCTION public.accept_offer(
  p_offer_id UUID,
  p_client_email TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_offer driver_offers%ROWTYPE;
  v_order orders%ROWTYPE;
  v_active_order_id UUID;
BEGIN
  SELECT * INTO v_offer
  FROM public.driver_offers
  WHERE id = p_offer_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Oferta no encontrada', 'status', 404);
  END IF;

  IF v_offer.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'error', 'La oferta ya no está pendiente', 'status', 409);
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = v_offer.order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Solicitud no encontrada', 'status', 404);
  END IF;

  IF lower(COALESCE(v_order.client_email, '')) <> lower(p_client_email) THEN
    RETURN jsonb_build_object('success', false, 'error', 'No es tu solicitud', 'status', 403);
  END IF;

  IF v_order.status NOT IN ('pending', 'negotiating') THEN
    RETURN jsonb_build_object('success', false, 'error', 'La solicitud ya fue asignada', 'status', 409);
  END IF;

  -- Serialize all acceptances for this driver. This closes the simultaneous
  -- client race without locking or changing scheduled services.
  PERFORM pg_advisory_xact_lock(hashtext(v_offer.driver_email));

  IF v_order.date_scheduled IS NULL
     AND COALESCE(v_order.order_type, 'envio') <> 'mandadito' THEN
    SELECT o.id INTO v_active_order_id
    FROM public.orders o
    WHERE o.accepted_by = v_offer.driver_email
      AND o.id <> v_order.id
      AND o.date_scheduled IS NULL
      AND COALESCE(o.order_type, 'envio') <> 'mandadito'
      AND o.status IN (
        'accepted', 'awaiting_payment', 'payment_confirmed',
        'picking_up', 'at_pickup', 'picked_up', 'in_transit',
        'returning', 'driver_returning', 'return_delivered', 'return_rejected'
      )
    LIMIT 1;

    IF v_active_order_id IS NOT NULL THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'El conductor ya fue asignado a otro servicio',
        'status', 409
      );
    END IF;
  END IF;

  UPDATE public.driver_offers
  SET status = 'accepted', updated_at = now()
  WHERE id = p_offer_id;

  UPDATE public.driver_offers
  SET status = 'rejected', updated_at = now()
  WHERE order_id = v_offer.order_id
    AND id <> p_offer_id
    AND status = 'pending';

  IF v_order.date_scheduled IS NULL
     AND COALESCE(v_order.order_type, 'envio') <> 'mandadito' THEN
    -- Any other pending immediate offer from this driver is now stale.
    UPDATE public.driver_offers other_offer
    SET status = 'expired', updated_at = now()
    WHERE other_offer.driver_email = v_offer.driver_email
      AND other_offer.id <> p_offer_id
      AND other_offer.status = 'pending'
      AND EXISTS (
        SELECT 1
        FROM public.orders other_order
        WHERE other_order.id = other_offer.order_id
          AND other_order.date_scheduled IS NULL
          AND COALESCE(other_order.order_type, 'envio') <> 'mandadito'
      );
  END IF;

  UPDATE public.orders
  SET status = 'accepted',
      accepted_by = v_offer.driver_email,
      accepted_at = now(),
      offer = v_offer.amount
  WHERE id = v_order.id;

  RETURN jsonb_build_object(
    'success', true,
    'driver_email', v_offer.driver_email,
    'amount', v_offer.amount,
    'offer', row_to_json(v_offer)
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.accept_offer(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_offer(uuid, text) TO service_role;
