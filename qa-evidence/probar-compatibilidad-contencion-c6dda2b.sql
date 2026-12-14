-- Only on a disposable reproduction of c6dda2b. Uses synthetic IDs and rolls back.
\set ON_ERROR_STOP on
BEGIN;
SELECT set_config('request.jwt.claim.role', 'service_role', true);
INSERT INTO public.juntas (id, name, slug, invite_code, region, subscription_status, subscription_plan)
VALUES ('5eea1111-1111-4111-8111-111111111111', 'Control', 'audit-emergency-c6', 'AUE123', 'Metropolitana', 'authorized', 'juntapp_web');

ALTER TABLE auth.users DISABLE TRIGGER USER;
INSERT INTO auth.users (id, email, raw_user_meta_data)
VALUES ('5eea2222-2222-4222-8222-222222222222', 'emergency-actor@example.invalid', '{}');
ALTER TABLE auth.users ENABLE TRIGGER USER;

INSERT INTO public.households (id, junta_id, address, normalized_address, created_at)
VALUES ('5eea3333-3333-4333-8333-333333333333', '5eea1111-1111-4111-8111-111111111111',
  'Calle Control 123', 'calle control 123', now() - interval '2 months');
INSERT INTO public.profiles (id, junta_id, household_id, email, name, rut, address, role, board_position, membership_status)
VALUES ('5eea2222-2222-4222-8222-222222222222', '5eea1111-1111-4111-8111-111111111111',
  '5eea3333-3333-4333-8333-333333333333', 'emergency-actor@example.invalid', 'Control de Emergencia',
  '991234563', 'Calle Control 123', 'dirigente', 'presidente', 'active');
INSERT INTO public.website_pages (junta_id, published)
VALUES ('5eea1111-1111-4111-8111-111111111111', true);

-- Existing routes use a service JWT and pass the verified user ID explicitly.
SET LOCAL ROLE service_role;
DO $$
DECLARE
  junta constant uuid := '5eea1111-1111-4111-8111-111111111111';
  actor_id constant uuid := '5eea2222-2222-4222-8222-222222222222';
  home constant uuid := '5eea3333-3333-4333-8333-333333333333';
  current_period date := date_trunc('month', public.current_chile_date())::date;
  provider_batch uuid;
  tx bigint;
BEGIN
  SELECT transaction_id INTO tx FROM public.record_manual_due_payment_batch(junta, home, ARRAY[current_period], 'cash', actor_id);
  IF tx IS NULL OR public.reverse_manual_household_dues(junta, home, ARRAY[current_period], actor_id) IS NULL THEN
    RAISE EXCEPTION 'The deployed manual flows did not complete';
  END IF;

  provider_batch := public.create_due_payment_batch(junta, home,
    ARRAY[(current_period + interval '1 month')::date], 'emergency-checkout-fixture', actor_id);
  PERFORM public.claim_due_batch_checkout(provider_batch, NULL);
  PERFORM public.complete_due_batch_checkout(provider_batch, 1, 'fixture-preference', 'https://example.invalid/checkout', now() + interval '30 minutes');
  PERFORM public.record_approved_due_payment_batch(provider_batch, 'fixture-provider-payment', now());
  PERFORM public.record_refunded_due_payment_batch(provider_batch, 'fixture-provider-payment');
  IF NOT EXISTS (SELECT 1 FROM public.due_provider_receipts
    WHERE batch_id = provider_batch AND state = 'refunded' AND refund_transaction_id IS NOT NULL) THEN
    RAISE EXCEPTION 'The deployed service flow did not produce the expected local refund';
  END IF;

  PERFORM public.store_mercadopago_junta_account(junta, 789123, 'synthetic-access', NULL, NULL, NULL, 'synthetic-key');
  IF (SELECT access_token FROM public.get_mercadopago_junta_account(junta, 'synthetic-key')) IS DISTINCT FROM 'synthetic-access' THEN
    RAISE EXCEPTION 'The deployed credential round trip failed';
  END IF;
  IF NOT (SELECT allowed FROM public.consume_rate_limit('emergency-service-test', 3, 60)) THEN
    RAISE EXCEPTION 'The deployed rate limiter failed';
  END IF;
  PERFORM public.superadmin_member_counts();
  PERFORM public.superadmin_due_summary(NULL);
  PERFORM public.superadmin_treasury_summary(NULL, NULL);
END;
$$;
RESET ROLE;

SET LOCAL ROLE anon;
DO $$
BEGIN
  IF public.get_public_website('audit-emergency-c6') IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.list_public_websites() WHERE slug = 'audit-emergency-c6'
  ) THEN RAISE EXCEPTION 'Public website RPCs did not preserve their behavior'; END IF;
END;
$$;
ROLLBACK;
SELECT 'EMERGENCY_C6_SERVICE_AND_PUBLIC_COMPATIBILITY=VERIFIED' AS result;
