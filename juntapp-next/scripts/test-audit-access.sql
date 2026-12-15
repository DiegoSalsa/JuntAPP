\set ON_ERROR_STOP on
BEGIN;

DO $$
DECLARE
  signature text;
  server_functions text[] := ARRAY[
    'search_pay_addresses(text,text)',
    'guest_due_checkout(text,text,date[],bigint)',
    'guest_consume_household_budget(text,text)',
    'guest_checkout_available(text,bigint)',
    'guest_reserve_checkout(text,text,text,date[],bigint,text,bigint)',
    'guest_checkout_status(text,text,uuid,boolean)',
    'guest_mp_checkout_context(text,text,uuid)',
    'guest_mp_claim(text,text,uuid,bigint)',
    'guest_mp_record_payment(uuid,bigint,text,text,bigint,text,boolean,timestamptz,bigint)',
    'guest_mp_close_expired(text,text,uuid,bigint,text)',
    'guest_payment_portal(text,text,bigint,boolean)',
    'guest_record_mp_observation(uuid,uuid,bigint,text,text,bigint,text,boolean,timestamptz,bigint,timestamptz)',
    'guest_close_mp_reservation(uuid,uuid,bigint,text)', 'guest_claim_reconciliation(integer)',
    'guest_finish_reconciliation(uuid,uuid,text)', 'guest_create_receipt_download(text,text,uuid,text)',
    'guest_read_receipt_download(text,text)',
    'guest_settlement_is_guest(uuid,text,text)',
    'guest_receipt_document(text,uuid,text,text)', 'guest_reconciliation_health()',
    'guest_due_result(text,text,uuid,text)',
    'open_pay_address(text,text,text)',
    'create_due_payment_batch(uuid,uuid,date[],text,uuid)',
    'claim_due_batch_checkout(uuid,text)',
    'complete_due_batch_checkout(uuid,integer,text,text,timestamptz)',
    'record_approved_due_payment_batch(uuid,text,timestamptz)',
    'record_refunded_due_payment_batch(uuid,text)',
    'record_approved_member_due(uuid,text,timestamptz)',
    'record_refunded_member_due(uuid,text)',
    'record_manual_due_payment_batch(uuid,uuid,date[],text,uuid)',
    'reverse_manual_household_dues(uuid,uuid,date[],uuid)',
    'upsert_mercadopago_operation(jsonb)',
    'store_mercadopago_junta_account(uuid,bigint,text,text,text,timestamptz,text)',
    'get_mercadopago_junta_account(uuid,text)',
    'superadmin_member_counts()', 'superadmin_due_summary(timestamptz)',
    'superadmin_treasury_summary(date,date)', 'consume_rate_limit(text,integer,integer)',
    'issue_superadmin_challenge(text,uuid,text)', 'verify_superadmin_challenge(text,uuid,text)',
    'finalize_superadmin_junta_owner(uuid,uuid,text)',
    'assert_mercadopago_connection_actor(uuid,uuid)',
    'connect_mercadopago_junta_account(uuid,uuid,bigint,text,text,text,timestamptz,text)',
    'disconnect_mercadopago_junta_account(uuid,uuid)',
    'prepare_directory_account(text,text)', 'claim_mercadopago_refresh(uuid,uuid,text)',
    'complete_mercadopago_refresh(uuid,uuid,bigint,text,text,text,timestamptz,text)'
  ];
  public_functions oid[] := ARRAY[
    'public.get_public_website(text)'::regprocedure, 'public.list_public_websites()'::regprocedure,
    'public.portal_public_entries(text)'::regprocedure, 'public.portal_public_document(uuid)'::regprocedure,
    'public.portal_public_media(uuid,text)'::regprocedure,
    'public.office_public_documents(text)'::regprocedure,
    'public.office_public_file(text,uuid)'::regprocedure
  ];
  member_functions oid[] := public_functions || ARRAY[
    'public.board_contacts(uuid)'::regprocedure, 'public.cast_anonymous_vote(uuid,text)'::regprocedure,
    'public.current_junta_id()'::regprocedure, 'public.current_user_board_position()'::regprocedure,
    'public.current_user_role()'::regprocedure, 'public.has_poll_participated(uuid)'::regprocedure,
    'public.is_active_member()'::regprocedure, 'public.junta_due_history(uuid[],integer,integer)'::regprocedure,
    'public.junta_due_household_counts(uuid,date)'::regprocedure, 'public.junta_has_secretary()'::regprocedure,
    'public.guest_reconciliation_issues(uuid)'::regprocedure,
    'public.junta_roster_page(date,text,text,text,text,integer,integer)'::regprocedure,
    'public.poll_overview()'::regprocedure, 'public.poll_results(uuid)'::regprocedure,
    'public.treasury_expense_breakdown(uuid,date,date,text,text)'::regprocedure,
    'public.treasury_monthly_summary(uuid,date,date,text,text)'::regprocedure,
    'public.treasury_summary(uuid,date,date,text,text)'::regprocedure,
    'public.junta_can(uuid,text)'::regprocedure, 'public.my_junta_mandates()'::regprocedure,
    'public.junta_mandate_candidates(uuid)'::regprocedure,
    'public.change_junta_mandate(uuid,uuid,text,timestamptz)'::regprocedure,
    'public.configure_junta_mandate(uuid,uuid,text,timestamptz,text[],boolean)'::regprocedure,
    'public.junta_mandate_permissions(uuid)'::regprocedure,
    'public.deactivate_legacy_member(uuid,uuid)'::regprocedure,
    'public.authorize_member_invitation(uuid,text,text)'::regprocedure,
    'public.directory_page(uuid,text,text,text,integer,integer,uuid)'::regprocedure,
    'public.directory_save_household(uuid,uuid,text,text)'::regprocedure,
    'public.directory_save_member(uuid,uuid,jsonb,text)'::regprocedure,
    'public.directory_end_membership(uuid,uuid,text)'::regprocedure,
    'public.directory_affiliation_history(uuid,uuid)'::regprocedure,
    'public.office_save_document(uuid,uuid,text,text,text,text)'::regprocedure,
    'public.office_document_state(uuid,uuid,text,uuid)'::regprocedure,
    'public.office_attach_cash_file(uuid,bigint,text,text)'::regprocedure,
    'public.office_reverse_cash_movement(uuid,bigint,text)'::regprocedure,
    'public.office_save_report_draft(uuid,text,date,date,boolean,text)'::regprocedure,
    'public.directory_readmit_member(uuid,uuid,date,text)'::regprocedure,
    'public.directory_import(uuid,jsonb,boolean)'::regprocedure,
    'public.directory_claim_account(text)'::regprocedure,
    'public.portal_entitled(uuid)'::regprocedure,
    'public.manage_pay_pass(uuid,uuid,text,text,text,boolean,uuid)'::regprocedure,
    'public.pilot_import_batches(uuid)'::regprocedure,
    'public.pilot_import_roster(uuid,text,jsonb,boolean)'::regprocedure,
    'public.pilot_import_dues(uuid,text,integer,jsonb,boolean,text)'::regprocedure,
    'public.pilot_treasury_grid(uuid,date,integer,text,text,text,integer,integer)'::regprocedure,
    'public.pilot_treasury_receipt(uuid,uuid)'::regprocedure,
    'public.pilot_issue_qr_batch(uuid,text,jsonb)'::regprocedure
  ]::oid[];
  routine oid;
BEGIN
  IF to_regprocedure('public.set_manual_household_due(uuid,uuid,text,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'Manual payments still have an implicit-actor entry point';
  END IF;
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
-- Publication on the new portal belongs to Presidencia. The fixture started as a treasurer.
UPDATE public.profiles SET board_position = 'presidente' WHERE id = '88888888-8888-4888-8888-888888888888';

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
  PERFORM set_config('request.headers',jsonb_build_object('x-juntapp-audit-actor',owner_profile)::text,true);
  BEGIN
    PERFORM public.connect_mercadopago_junta_account(target_junta, owner_profile, 4810001,
      'local-fixture-token', NULL, NULL, NULL, test_key);
    RAISE EXCEPTION 'A commercially pending organization connected a payment provider';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE public.juntas SET subscription_status='authorized' WHERE id=target_junta;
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

SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.headers', '{"x-juntapp-audit-actor":"33333333-3333-4333-8333-333333333333"}', true);
DO $$
DECLARE
  verified_actor constant uuid := '33333333-3333-4333-8333-333333333333';
  other_junta constant uuid := '99999999-9999-4999-8999-999999999999';
  other_home constant uuid := 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  target_junta constant uuid := '11111111-1111-4111-8111-111111111111';
  target_home constant uuid := '22222222-2222-4222-8222-222222222222';
  periods date[] := ARRAY[(date_trunc('month', public.current_chile_date()) + interval '10 months')::date];
  paid record;
  retry record;
  reversal bigint;
BEGIN
  SELECT * INTO paid FROM public.record_manual_due_payment_batch(target_junta, target_home, periods, 'cash', verified_actor);
  SELECT * INTO retry FROM public.record_manual_due_payment_batch(target_junta, target_home, periods, 'cash', verified_actor);
  IF paid.transaction_id IS NULL OR retry.transaction_id IS DISTINCT FROM paid.transaction_id THEN
    RAISE EXCEPTION 'Repeat payment produced a different transaction';
  END IF;
  reversal := public.reverse_manual_household_dues(target_junta, target_home, periods, verified_actor);
  PERFORM public.reverse_manual_household_dues(target_junta, target_home, periods, verified_actor);
  IF reversal IS NULL OR (SELECT count(*) FROM public.transactions
      WHERE id IN (paid.transaction_id, reversal) AND created_by = verified_actor) <> 2 THEN
    RAISE EXCEPTION 'Manual payment or reversal lost its verified actor';
  END IF;
  IF (SELECT count(*) FROM public.administrative_audit_events
      WHERE junta_id = target_junta AND entity_id = paid.batch_id::text AND actor = verified_actor::text
      AND operation IN ('dues.manual_payment', 'dues.manual_reversal')) <> 2 THEN
    RAISE EXCEPTION 'Expected exactly two attributed manual payment audit events';
  END IF;
  BEGIN
    PERFORM public.record_manual_due_payment_batch(other_junta, other_home, periods, 'cash', verified_actor);
    RAISE EXCEPTION 'An actor outside the junta should be denied';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;
RESET ROLE;
ROLLBACK;
