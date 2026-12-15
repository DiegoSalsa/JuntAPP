\set ON_ERROR_STOP on
BEGIN;
SELECT set_config('request.jwt.claim.role','service_role',true);
UPDATE public.juntas SET subscription_plan='juntapp_web' WHERE id='11111111-1111-4111-8111-111111111111';
INSERT INTO public.households(id,junta_id,address,normalized_address)
VALUES ('8ecff5d2-2270-44a0-8eb2-757d1f8b6b2e','11111111-1111-4111-8111-111111111111','Pasaje RC 17','pasaje rc 17');
INSERT INTO juntapp_private.guest_sandbox_juntas VALUES ('11111111-1111-4111-8111-111111111111');
INSERT INTO juntapp_private.guest_mp_sandbox_merchants VALUES ('11111111-1111-4111-8111-111111111111',821557);
INSERT INTO juntapp_private.guest_test_installation VALUES ('otro-cluster',current_database(),'local');

DO $$
DECLARE scope constant uuid:='11111111-1111-4111-8111-111111111111';
DECLARE slug constant text:='due-test-junta';
DECLARE visitor constant text:=repeat('a',64);
DECLARE receipt constant text:=repeat('b',64);
DECLARE download constant text:=repeat('c',64);
DECLARE periods date[]:=ARRAY[date_trunc('month',now() AT TIME ZONE 'America/Santiago')::date];
DECLARE amount bigint;
DECLARE checkout_id uuid;
DECLARE batch uuid;
DECLARE attempt int;
DECLARE reservation jsonb;
DECLARE job jsonb;
DECLARE lease uuid;
DECLARE approved_at timestamptz:=now()-interval '20 minutes';
BEGIN
  PERFORM public.open_pay_address(slug,'Pasaje RC 17',visitor);
  amount:=(public.pay_pass_quote(slug,visitor,periods)->>'amount')::bigint;
  IF public.guest_reserve_checkout(slug,visitor,receipt,periods,amount,'simulated',NULL) IS NOT NULL
    OR public.guest_checkout_available(slug,821557)
    OR public.guest_reserve_checkout(slug,visitor,receipt,periods,amount,'mp_sandbox',821557) IS NOT NULL THEN
    RAISE EXCEPTION 'A marker copied from another database allowed a test provider';
  END IF;
  INSERT INTO juntapp_private.guest_test_installation
    SELECT system_identifier::text,current_database(),'local' FROM pg_control_system();
  IF NOT public.guest_checkout_available(slug,821557)
    OR public.guest_payment_portal(slug,'mp_live',821557) IS NOT NULL THEN
    RAISE EXCEPTION 'The isolated database did not distinguish sandbox from live';
  END IF;
  reservation:=public.guest_reserve_checkout(slug,visitor,receipt,periods,amount,'mp_sandbox',821557);
  checkout_id:=(reservation->>'operation')::uuid;
  attempt:=(public.guest_mp_claim(slug,receipt,checkout_id,821557)->>'attempt')::int;
  batch:=(public.guest_mp_checkout_context(slug,receipt,checkout_id)->>'id')::uuid;
  PERFORM public.complete_due_batch_checkout(batch,attempt,'sandbox-rc1','https://www.mercadopago.cl/checkout',now()+interval '30 minutes');

  UPDATE juntapp_private.guest_reconciliation_jobs q SET due_at=now()-interval '1 second' WHERE q.operation=checkout_id;
  SELECT value INTO STRICT job FROM public.guest_claim_reconciliation(6) value;
  lease:=(job->>'lease')::uuid;
  IF job->>'operation' IS DISTINCT FROM checkout_id::text OR job ? 'receipt' OR job ? 'session'
    OR EXISTS(SELECT 1 FROM public.guest_claim_reconciliation(6)) OR public.guest_finish_reconciliation(checkout_id,gen_random_uuid(),'verified') THEN
    RAISE EXCEPTION 'Worker scope, concurrent claims or lease identity failed';
  END IF;
  IF NOT public.guest_finish_reconciliation(checkout_id,lease,'provider_error') THEN
    RAISE EXCEPTION 'The worker could not complete its lease';
  END IF;
  IF (public.guest_reconciliation_health()->>'retrying')::int<>1 THEN
    RAISE EXCEPTION 'Pending retry was missing from reconciliation health';
  END IF;
  IF EXISTS(SELECT 1 FROM public.guest_claim_reconciliation(6)) OR NOT EXISTS(SELECT 1 FROM juntapp_private.guest_reconciliation_jobs q
      WHERE q.operation=checkout_id AND outcome='provider_error' AND failures=1 AND due_at>=now()+interval '5 minutes') THEN
    RAISE EXCEPTION 'The job did not persist a bounded retry after the provider error';
  END IF;
  UPDATE juntapp_private.guest_reconciliation_jobs q SET due_at=now()-interval '1 second' WHERE q.operation=checkout_id;
  SELECT value INTO STRICT job FROM public.guest_claim_reconciliation(6) value;
  IF (job->>'lease')::uuid=lease OR NOT public.guest_finish_reconciliation(checkout_id,(job->>'lease')::uuid,'verified') THEN
    RAISE EXCEPTION 'A retried job did not use a new lease';
  END IF;

  PERFORM public.guest_record_mp_observation(checkout_id,scope,821557,'821557001','approved',amount,'CLP',false,approved_at,0,approved_at);
  IF NOT public.guest_create_receipt_download(slug,receipt,checkout_id,download) THEN
    RAISE EXCEPTION 'The approved receipt could not issue a scoped download';
  END IF;
  IF public.guest_read_receipt_download(slug,download)->>'operation' IS DISTINCT FROM checkout_id::text
    OR public.guest_read_receipt_download('due-test-junta-dos',download) IS NOT NULL
    OR public.guest_checkout_status(slug,download,checkout_id) IS NOT NULL
    OR public.guest_create_receipt_download(slug,download,checkout_id,repeat('d',64)) THEN
    RAISE EXCEPTION 'The recovery link was not isolated to one receipt';
  END IF;
  IF public.guest_receipt_document(slug,checkout_id,receipt,NULL)->>'address' IS DISTINCT FROM 'Pasaje RC 17'
    OR public.guest_receipt_document(slug,NULL,NULL,download)->>'junta' IS NULL
    OR public.guest_checkout_status(slug,receipt,checkout_id) ? 'address'
    OR public.guest_receipt_document('due-test-junta-dos',NULL,NULL,download) IS NOT NULL
    OR public.guest_receipt_document(slug,checkout_id,NULL,download) IS NOT NULL THEN
    RAISE EXCEPTION 'Receipt metadata was missing or leaked outside the download scope';
  END IF;
  PERFORM public.guest_record_mp_observation(checkout_id,scope,821557,'821557001','approved',amount,'CLP',false,approved_at,100,approved_at+interval '1 minute');
  PERFORM public.guest_record_mp_observation(checkout_id,scope,821557,'821557001','approved',amount,'CLP',false,approved_at,0,approved_at);
  IF public.guest_checkout_status(slug,receipt,checkout_id)->>'state' IS DISTINCT FROM 'review'
    OR public.guest_read_receipt_download(slug,download) IS NOT NULL
    OR public.guest_receipt_document(slug,NULL,NULL,download) IS NOT NULL
    OR (public.guest_reconciliation_health()->>'financialExceptions')::int<>1
    OR public.guest_checkout_status(slug,receipt,checkout_id)->>'receipt' IS NOT NULL THEN
    RAISE EXCEPTION 'An approved batch hid its partial refund or disclosed a stale receipt';
  END IF;
  PERFORM public.guest_record_mp_observation(checkout_id,scope,821557,'821557001','charged_back',amount,'CLP',false,approved_at,0,approved_at+interval '2 minutes');
  IF public.guest_checkout_status(slug,receipt,checkout_id)->>'state' IS DISTINCT FROM 'review'
    OR NOT EXISTS(SELECT 1 FROM juntapp_private.guest_provider_observations o WHERE o.operation=checkout_id AND state='charged_back') THEN
    RAISE EXCEPTION 'Chargeback did not move the approved checkout to review';
  END IF;
  PERFORM public.guest_record_mp_observation(checkout_id,scope,821557,'821557001','refunded',amount,'CLP',false,approved_at,amount,approved_at+interval '3 minutes');
  PERFORM public.guest_record_mp_observation(checkout_id,scope,821557,'821557001','refunded',amount,'CLP',false,approved_at,amount,approved_at+interval '3 minutes');
  IF public.guest_checkout_status(slug,receipt,checkout_id)->>'state' IS DISTINCT FROM 'refunded'
    OR (SELECT count(*) FROM public.due_provider_receipts WHERE batch_id=batch AND refund_transaction_id IS NOT NULL)<>1 THEN
    RAISE EXCEPTION 'The total refund was not unique after prior financial exceptions';
  END IF;
END
$$;

-- A production-shaped database is represented by the absence of the test marker.
DELETE FROM juntapp_private.guest_test_installation WHERE database_name=current_database();
INSERT INTO public.mercadopago_junta_accounts(junta_id,mercadopago_user_id,access_token_encrypted)
VALUES ('11111111-1111-4111-8111-111111111111',821557,decode('00','hex'));
DO $$
DECLARE slug constant text:='due-test-junta';
DECLARE scope constant uuid:='11111111-1111-4111-8111-111111111111';
DECLARE visitor constant text:=repeat('d',64);
DECLARE receipt constant text:=repeat('e',64);
DECLARE periods date[]:=ARRAY[(date_trunc('month',now() AT TIME ZONE 'America/Santiago')+interval '1 month')::date];
DECLARE amount bigint;
DECLARE checkout_id uuid;
BEGIN
  IF public.guest_payment_portal(slug,'mp_live',821557) IS NOT NULL
    OR public.guest_payment_portal(slug,'mp_sandbox',821557) IS NOT NULL
    OR public.guest_payment_portal(slug,'simulated',NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'Providers must be disabled by default even with a matching OAuth merchant';
  END IF;
  INSERT INTO juntapp_private.guest_live_merchants(junta_id,merchant_id,cluster_id,database_name,accept_new,reconcile)
    SELECT scope,821557,system_identifier::text,current_database(),true,true FROM pg_control_system();
  IF public.guest_payment_portal(slug,'mp_live',821557) IS NULL
    OR public.guest_payment_portal(slug,'mp_live',333) IS NOT NULL THEN
    RAISE EXCEPTION 'Tenant activation did not require the correct connected merchant';
  END IF;
  PERFORM public.open_pay_address(slug,'Pasaje RC 17',visitor);
  amount:=(public.pay_pass_quote(slug,visitor,periods)->>'amount')::bigint;
  checkout_id:=(public.guest_reserve_checkout(slug,visitor,receipt,periods,amount,'mp_live',821557)->>'operation')::uuid;
  PERFORM public.guest_mp_claim(slug,receipt,checkout_id,821557);
  UPDATE juntapp_private.guest_live_merchants SET accept_new=false WHERE junta_id=scope;
  IF public.guest_payment_portal(slug,'mp_live',821557) IS NOT NULL
    OR public.guest_payment_portal(slug,'mp_live',821557,false) IS NULL THEN
    RAISE EXCEPTION 'Pausing checkout also paused valid in-flight reconciliation';
  END IF;
  BEGIN
    PERFORM public.guest_record_mp_observation(checkout_id,scope,821557,'821557002','approved',amount,'CLP',false,now(),0,now());
    RAISE EXCEPTION 'A sandbox event was accepted for a live reservation';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  IF NOT public.guest_record_mp_observation(checkout_id,scope,821557,'821557002','approved',amount,'CLP',true,now(),0,now())
    OR public.guest_checkout_status(slug,receipt,checkout_id)->>'state' IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION 'A verified live observation failed with new checkouts paused';
  END IF;
  DELETE FROM public.mercadopago_junta_accounts WHERE junta_id=scope;
  IF public.guest_payment_portal(slug,'mp_live',821557,false) IS NOT NULL THEN
    RAISE EXCEPTION 'A revoked OAuth connection could still access the live adapter';
  END IF;
END
$$;
ROLLBACK;
SELECT 'RC1 lease and retry, financial exceptions, scoped receipt and provider isolation checks passed';
