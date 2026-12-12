-- Use the API's verified actor context for manual ledger mutations.
CREATE OR REPLACE FUNCTION public.assert_due_manual_actor(p_junta_id uuid, p_actor uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_actor IS NULL OR juntapp_private.audit_actor() IS DISTINCT FROM p_actor::text
    OR NOT EXISTS (SELECT 1 FROM public.profiles
      WHERE id = p_actor AND junta_id = p_junta_id AND role = 'dirigente' AND membership_status = 'active') THEN
    RAISE EXCEPTION 'Solo una directiva activa de la junta puede registrar o revertir pagos' USING ERRCODE = '42501';
  END IF;
END;
$$;

ALTER FUNCTION public.create_due_payment_batch(uuid, uuid, date[], text, uuid)
  RENAME TO create_due_payment_batch_internal;
REVOKE EXECUTE ON FUNCTION public.create_due_payment_batch_internal(uuid, uuid, date[], text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- Existing receipts and reversals remain processable after plan expiry.
CREATE FUNCTION public.create_due_payment_batch(
  p_junta_id uuid, p_household_id uuid, p_periods date[], p_request_key text, p_created_by uuid DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_created_by IS NULL OR juntapp_private.audit_actor() IS DISTINCT FROM p_created_by::text
    OR NOT EXISTS (SELECT 1 FROM public.profiles
      WHERE id = p_created_by AND junta_id = p_junta_id AND membership_status = 'active') THEN
    RAISE EXCEPTION 'El cobro requiere un socio activo de la junta' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.juntas j WHERE j.id = p_junta_id
    AND j.subscription_plan IN ('juntapp', 'juntapp_web') AND j.subscription_status = 'authorized'
    AND (j.billing_mode <> 'trial_then_subscription' OR j.trial_ends_at > now())) THEN
    RAISE EXCEPTION 'La suscripción vigente debe incluir la gestión de cuotas' USING ERRCODE = '42501';
  END IF;
  RETURN public.create_due_payment_batch_internal(p_junta_id, p_household_id, p_periods, p_request_key, p_created_by);
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_due_payment_batch(uuid, uuid, date[], text, uuid) TO service_role;
