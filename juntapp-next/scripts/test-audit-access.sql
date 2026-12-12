\set ON_ERROR_STOP on
BEGIN;

DO $$
DECLARE
  signature text;
  server_functions text[] := ARRAY[
    'create_due_payment_batch(uuid,uuid,date[],text,uuid)',
    'claim_due_batch_checkout(uuid,text)',
    'complete_due_batch_checkout(uuid,integer,text,text,timestamptz)',
    'record_approved_due_payment_batch(uuid,text,timestamptz)',
    'record_refunded_due_payment_batch(uuid,text)',
    'record_approved_member_due(uuid,text,timestamptz)',
    'record_refunded_member_due(uuid,text)',
    'record_manual_due_payment_batch(uuid,uuid,date[],text,uuid)',
    'reverse_manual_household_dues(uuid,uuid,date[],uuid)',
    'set_manual_household_due(uuid,uuid,text,text)',
    'upsert_mercadopago_operation(jsonb)',
    'store_mercadopago_junta_account(uuid,bigint,text,text,text,timestamptz,text)',
    'get_mercadopago_junta_account(uuid,text)',
    'superadmin_member_counts()', 'superadmin_due_summary(timestamptz)',
    'superadmin_treasury_summary(date,date)', 'consume_rate_limit(text,integer,integer)',
    'issue_superadmin_challenge(text,uuid,text)', 'verify_superadmin_challenge(text,uuid,text)',
    'finalize_superadmin_junta_owner(uuid,uuid,text)',
    'assert_mercadopago_connection_actor(uuid,uuid)',
    'connect_mercadopago_junta_account(uuid,uuid,bigint,text,text,text,timestamptz,text)',
    'disconnect_mercadopago_junta_account(uuid,uuid)'
  ];
  public_functions oid[] := ARRAY[
    'public.get_public_website(text)'::regprocedure, 'public.list_public_websites()'::regprocedure
  ];
  member_functions oid[] := public_functions || ARRAY[
    'public.board_contacts(uuid)'::regprocedure, 'public.cast_anonymous_vote(uuid,text)'::regprocedure,
    'public.current_junta_id()'::regprocedure, 'public.current_user_board_position()'::regprocedure,
    'public.current_user_role()'::regprocedure, 'public.has_poll_participated(uuid)'::regprocedure,
    'public.is_active_member()'::regprocedure, 'public.junta_due_history(uuid[],integer,integer)'::regprocedure,
    'public.junta_due_household_counts(uuid,date)'::regprocedure, 'public.junta_has_secretary()'::regprocedure,
    'public.junta_roster_page(date,text,text,text,text,integer,integer)'::regprocedure,
    'public.poll_overview()'::regprocedure, 'public.poll_results(uuid)'::regprocedure,
    'public.treasury_expense_breakdown(uuid,date,date,text,text)'::regprocedure,
    'public.treasury_monthly_summary(uuid,date,date,text,text)'::regprocedure,
    'public.treasury_summary(uuid,date,date,text,text)'::regprocedure
  ]::oid[];
  routine oid;
BEGIN
  FOREACH signature IN ARRAY server_functions LOOP
    routine := ('public.' || signature)::regprocedure;
    IF has_function_privilege('anon', routine, 'EXECUTE')
       OR has_function_privilege('authenticated', routine, 'EXECUTE')
       OR NOT has_function_privilege('service_role', routine, 'EXECUTE') THEN
      RAISE EXCEPTION 'Invalid service RPC privileges: %', signature;
    END IF;
  END LOOP;

  FOR routine IN
    SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND (p.prosecdef OR p.prorettype = 'trigger'::regtype)
  LOOP
    IF has_function_privilege('anon', routine, 'EXECUTE') IS DISTINCT FROM (routine = ANY(public_functions))
       OR has_function_privilege('authenticated', routine, 'EXECUTE') IS DISTINCT FROM (routine = ANY(member_functions)) THEN
      RAISE EXCEPTION 'Unexpected browser role privileges: %', routine::regprocedure;
    END IF;
  END LOOP;
END;
$$;

SET LOCAL ROLE service_role;
DO $$
DECLARE
  email text := 'otp@example.invalid';
  first_nonce uuid := '11111111-1111-4111-8111-111111111111';
  other_nonce uuid := '22222222-2222-4222-8222-222222222222';
BEGIN
  IF NOT public.issue_superadmin_challenge(email, first_nonce, 'valid-hash') THEN
    RAISE EXCEPTION 'Challenge creation failed';
  END IF;
  IF public.issue_superadmin_challenge(email, other_nonce, 'other-hash') THEN
    RAISE EXCEPTION 'Resend cooldown failed';
  END IF;
  FOR attempt IN 1..5 LOOP
    IF public.verify_superadmin_challenge(email, first_nonce, 'incorrect-hash') THEN
      RAISE EXCEPTION 'Incorrect code was accepted';
    END IF;
  END LOOP;
  IF public.verify_superadmin_challenge(email, first_nonce, 'valid-hash') THEN
    RAISE EXCEPTION 'Exhausted challenge was accepted';
  END IF;

  UPDATE public.superadmin_login_challenges AS c SET issued_at = now() - interval '61 seconds'
  WHERE c.nonce = first_nonce;
  IF NOT public.issue_superadmin_challenge(email, other_nonce, 'other-hash') THEN
    RAISE EXCEPTION 'Resend after cooldown failed';
  END IF;
  IF NOT public.verify_superadmin_challenge(email, other_nonce, 'other-hash') THEN
    RAISE EXCEPTION 'Valid challenge was denied';
  END IF;
  IF public.verify_superadmin_challenge(email, other_nonce, 'other-hash') THEN
    RAISE EXCEPTION 'Consumed challenge was accepted';
  END IF;
END;
$$;
RESET ROLE;

-- Reuse the two junta fixtures created by the payment/roster integration script.
SELECT set_config('request.jwt.claim.role', 'service_role', true);
UPDATE public.juntas SET subscription_plan = 'juntapp_web' WHERE slug = 'due-test-junta-b';

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', true);
DO $$
BEGIN
  BEGIN
    INSERT INTO public.website_pages (junta_id, published) VALUES ('11111111-1111-4111-8111-111111111111', true);
    RAISE EXCEPTION 'Basic plan could publish a website';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;

SELECT set_config('request.jwt.claim.sub', '88888888-8888-4888-8888-888888888888', true);
INSERT INTO public.website_pages (junta_id, published, content, draft_content)
VALUES ('99999999-9999-4999-8999-999999999999', true, '{"title":"Published"}', '{"title":"Draft"}');
RESET ROLE;

-- Existing published rows for ineligible plans must also stay private.
INSERT INTO public.website_pages (junta_id, published) VALUES ('11111111-1111-4111-8111-111111111111', true)
ON CONFLICT (junta_id) DO UPDATE SET published = true;

SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claim.role', 'anon', true);
SELECT set_config('request.jwt.claim.sub', '', true);
DO $$
BEGIN
  IF public.get_public_website('due-test-junta') IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.list_public_websites() WHERE slug = 'due-test-junta') THEN
    RAISE EXCEPTION 'Basic plan website was served publicly';
  END IF;
  IF public.get_public_website('due-test-junta-b')->'content'->>'title' IS DISTINCT FROM 'Published'
     OR NOT EXISTS (SELECT 1 FROM public.list_public_websites() WHERE slug = 'due-test-junta-b') THEN
    RAISE EXCEPTION 'Entitled website snapshot was not served';
  END IF;
END;
$$;
RESET ROLE;

-- Use the real auth.users trigger and the same invitation records as the action.
SELECT set_config('request.jwt.claim.role', 'service_role', true);
INSERT INTO public.juntas (id, name, slug, region, invite_code, subscription_status)
VALUES ('aaaa1111-1111-4111-8111-111111111111', 'Junta alta manual', 'audit-manual-junta', 'Metropolitana', 'AUD123', 'authorized');
SET LOCAL ROLE service_role;
INSERT INTO public.member_invitations (junta_id, email, rut)
VALUES ('aaaa1111-1111-4111-8111-111111111111', 'audit-owner@example.invalid', '991234563');
RESET ROLE;
INSERT INTO auth.users (id, email, raw_user_meta_data)
VALUES ('aaaa2222-2222-4222-8222-222222222222', 'audit-owner@example.invalid',
  '{"junta_action":"join", "invite_code":"AUD123", "rut":"991234563", "phone":"912345678", "address":"Calle Uno 123", "name":"Titular de Prueba"}');
SET LOCAL ROLE service_role;
SELECT public.finalize_superadmin_junta_owner('aaaa1111-1111-4111-8111-111111111111', 'aaaa2222-2222-4222-8222-222222222222', 'pending');
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.juntas WHERE slug = 'audit-manual-junta'
    AND owner_id = 'aaaa2222-2222-4222-8222-222222222222' AND subscription_status = 'pending')
    OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = 'aaaa2222-2222-4222-8222-222222222222'
      AND role = 'dirigente' AND board_position = 'presidente') THEN
    RAISE EXCEPTION 'Manual owner invitation did not establish the correct membership';
  END IF;
END;
$$;

DO $$
DECLARE
  target_junta uuid := 'aaaa1111-1111-4111-8111-111111111111';
  owner_profile uuid := 'aaaa2222-2222-4222-8222-222222222222';
  test_key text := 'local-fixture-key';
BEGIN
  PERFORM public.connect_mercadopago_junta_account(target_junta, owner_profile, 4810001,
    'local-fixture-token', NULL, NULL, NULL, test_key);
  IF (SELECT access_token FROM public.get_mercadopago_junta_account(target_junta, test_key))
      IS DISTINCT FROM 'local-fixture-token' THEN
    RAISE EXCEPTION 'Service could not read the authorized test connection';
  END IF;
  PERFORM public.disconnect_mercadopago_junta_account(target_junta, owner_profile);
  PERFORM public.disconnect_mercadopago_junta_account(target_junta, owner_profile);
  IF EXISTS (SELECT 1 FROM public.get_mercadopago_junta_account(target_junta, test_key))
     OR (SELECT count(*) FROM public.mercadopago_connection_events
       WHERE junta_id = target_junta AND actor_id = owner_profile) <> 2 THEN
    RAISE EXCEPTION 'Mercado Pago audit events did not match connection changes';
  END IF;
  IF (SELECT count(*) FROM public.administrative_audit_events
      WHERE junta_id = target_junta AND actor = owner_profile::text
      AND operation IN ('mercadopago.connected','mercadopago.disconnected')) <> 2 THEN
    RAISE EXCEPTION 'Administrative ledger did not attribute the provider connection changes';
  END IF;
END;
$$;
RESET ROLE;

SELECT 'database access and superadmin challenge checks passed' AS result;
ROLLBACK;
