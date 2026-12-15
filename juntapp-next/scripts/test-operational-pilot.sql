\set ON_ERROR_STOP on
BEGIN;
SELECT set_config('request.jwt.claim.role','service_role',true);
INSERT INTO juntapp_private.guest_test_installation
  SELECT system_identifier::text,current_database(),'local' FROM pg_control_system();
INSERT INTO public.households(id,junta_id,address,normalized_address,created_at)
VALUES ('655c13e8-1e71-45a4-936a-d809d2b78cf4','11111111-1111-4111-8111-111111111111','Avenida Sandbox 39','avenida sandbox 39',now());
UPDATE public.juntas SET subscription_plan='juntapp_web' WHERE id='11111111-1111-4111-8111-111111111111';
INSERT INTO juntapp_private.guest_mp_sandbox_merchants VALUES('11111111-1111-4111-8111-111111111111',987612);

SET LOCAL ROLE service_role;
DO $$
DECLARE
  slug constant text:='due-test-junta';
  session text:=repeat('4',64);
  receipt text:=repeat('5',64);
  home constant uuid:='655c13e8-1e71-45a4-936a-d809d2b78cf4';
  months date[]:=ARRAY[date_trunc('month',now() AT TIME ZONE 'America/Santiago')::date];
  amount bigint;
  reserved jsonb;
  ref uuid;
  lease jsonb;
  batch uuid;
BEGIN
  IF NOT public.guest_checkout_available(slug,987612) OR public.guest_checkout_available(slug,111) OR
    NOT public.open_pay_address(slug,'Avenida Sandbox 39',session) THEN RAISE EXCEPTION 'Sandbox scope was not isolated'; END IF;
  amount:=(public.pay_pass_quote(slug,session,months)->>'amount')::bigint;
  FOR attempt IN 1..8 LOOP
    IF NOT public.guest_consume_household_budget(slug,session) THEN RAISE EXCEPTION 'Budget rejected an allowed attempt'; END IF;
    BEGIN
      PERFORM public.guest_reserve_checkout(slug,session,receipt,months,amount-1,'mp_sandbox',987612);
      RAISE EXCEPTION 'Checkout accepted a stale amount';
    EXCEPTION WHEN invalid_parameter_value THEN NULL;
    END;
  END LOOP;
  IF public.guest_consume_household_budget(slug,session) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Failed reservations did not charge the separately committed household budget';
  END IF;
  reserved:=public.guest_reserve_checkout(slug,session,receipt,months,amount,'mp_sandbox',987612);
  ref:=(reserved->>'operation')::uuid;
  IF public.guest_checkout_status(slug,session,ref) IS NOT NULL OR public.guest_due_result(slug,session,ref,'approved') IS NOT NULL OR ref IS NULL THEN
    RAISE EXCEPTION 'An address session or demo decision accessed a sandbox receipt';
  END IF;
  lease:=public.guest_mp_claim(slug,receipt,ref,987612);
  batch:=(public.guest_mp_checkout_context(slug,receipt,ref)->>'id')::uuid;
  PERFORM public.complete_due_batch_checkout(batch,(lease->>'attempt')::int,'fixture-preference','https://www.mercadopago.cl/fixture',now()+interval '20 min');
  IF public.guest_checkout_status(slug,receipt,ref)->'receipt'<>'null'::jsonb THEN
    RAISE EXCEPTION 'A browser read triggered settlement';
  END IF;
  BEGIN
    PERFORM public.guest_mp_record_payment(ref,987612,'800033','approved',amount,'CLP',true,now(),0);
    RAISE EXCEPTION 'A live provider event settled a test checkout';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.guest_mp_record_payment(ref,99,'800033','approved',amount,'CLP',false,now(),0);
    RAISE EXCEPTION 'An event for a different merchant settled the checkout';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  PERFORM public.guest_mp_record_payment(ref,987612,'800033','approved',amount,'CLP',false,now(),0);
  PERFORM public.guest_mp_record_payment(ref,987612,'800033','approved',amount,'CLP',false,now(),0);
  IF public.guest_checkout_status(slug,receipt,NULL)->>'state' IS DISTINCT FROM 'approved'
    OR (SELECT count(*) FROM public.due_provider_receipts WHERE household_id=home AND batch_id=batch)<>1 THEN
    RAISE EXCEPTION 'A guest could not recover the receipt or a provider retry duplicated it';
  END IF;
  PERFORM public.guest_mp_record_payment(ref,987612,'800033','refunded',amount,'CLP',false,now(),amount);
  IF public.guest_checkout_status(slug,receipt,ref)->>'state' IS DISTINCT FROM 'refunded' THEN
    RAISE EXCEPTION 'A provider refund did not reverse the dues batch';
  END IF;
END
$$;
RESET ROLE;

DO $$
DECLARE slug constant text:='due-test-junta';
DECLARE old_session text:=repeat('6',64);
DECLARE new_session text:=repeat('7',64);
DECLARE receipt text:=repeat('5',64);
DECLARE periods date[]:=ARRAY[(date_trunc('month',now() AT TIME ZONE 'America/Santiago')+interval '1 month')::date];
DECLARE amount bigint;
DECLARE abandoned uuid;
DECLARE replacement uuid;
DECLARE batch uuid;
DECLARE initial_lease jsonb;
BEGIN
  PERFORM public.open_pay_address(slug,'Avenida Sandbox 39',old_session);
  amount:=(public.pay_pass_quote(slug,old_session,periods)->>'amount')::bigint;
  abandoned:=(public.guest_reserve_checkout(slug,old_session,receipt,periods,amount,'mp_sandbox',987612)->>'operation')::uuid;
  initial_lease:=public.guest_mp_claim(slug,receipt,abandoned,987612);
  batch:=(public.guest_mp_checkout_context(slug,receipt,abandoned)->>'id')::uuid;
  UPDATE public.due_payment_batch_attempts SET lease_until=now()-interval '5 seconds' WHERE batch_id=batch;
  IF public.guest_mp_claim(slug,receipt,abandoned,987612)->>'attempt' IS DISTINCT FROM initial_lease->>'attempt' THEN
    RAISE EXCEPTION 'Lost provider response could not recover the same checkout attempt';
  END IF;
  UPDATE juntapp_private.guest_due_intents SET expires_at=now()-interval '1 second' WHERE batch_id=batch;
  IF NOT public.guest_mp_close_expired(slug,receipt,abandoned,987612,NULL) THEN
    RAISE EXCEPTION 'Verified expired checkout with a missing local preference could not release its reservation';
  END IF;
  PERFORM public.open_pay_address(slug,'Avenida Sandbox 39',new_session);
  replacement:=(public.guest_reserve_checkout(slug,new_session,receipt,periods,amount,'mp_sandbox',987612)->>'operation')::uuid;
  PERFORM public.guest_mp_record_payment(abandoned,987612,'800034','approved',amount,'CLP',false,now(),0);
  IF replacement IS NULL OR public.guest_checkout_status(slug,receipt,replacement)->>'state' IS DISTINCT FROM 'pending'
    OR public.guest_checkout_status(slug,receipt,abandoned)->>'state' IS DISTINCT FROM 'review' THEN
    RAISE EXCEPTION 'Late credit should be recorded for review without covering the replacement';
  END IF;
END
$$;
ROLLBACK;

BEGIN;
SELECT set_config('request.jwt.claim.role','service_role',true);
ALTER TABLE auth.users DISABLE TRIGGER USER;
UPDATE public.juntas SET subscription_plan='juntapp_web' WHERE id='11111111-1111-4111-8111-111111111111';
INSERT INTO auth.users(id,email,aud,role)
VALUES ('d4e2996d-de12-4f21-a497-2215ebdde704','pilot-president@example.invalid','authenticated','authenticated');
ALTER TABLE auth.users ENABLE TRIGGER USER;
INSERT INTO public.junta_mandates(junta_id,account_id,position,source)
VALUES ('11111111-1111-4111-8111-111111111111','d4e2996d-de12-4f21-a497-2215ebdde704','presidente','mandate'),
       ('11111111-1111-4111-8111-111111111111','66666666-6666-4666-8666-666666666666','dirigente','mandate');
INSERT INTO storage.objects(bucket_id,name) VALUES
 ('office-private','11111111-1111-4111-8111-111111111111/secretaria/11a48102-f538-4b73-b56c-454d70078343.pdf'),
 ('office-private','11111111-1111-4111-8111-111111111111/caja/d430f620-ed12-4bf6-a7f7-4dc2484b5896.pdf');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','d4e2996d-de12-4f21-a497-2215ebdde704',true),set_config('request.jwt.claim.role','authenticated',true);
DO $$
DECLARE scope constant uuid:='11111111-1111-4111-8111-111111111111';
DECLARE resident constant uuid:='66666666-6666-4666-8666-666666666666';
DECLARE member uuid;
DECLARE doc uuid;
DECLARE version uuid;
DECLARE movement bigint;
DECLARE reversal bigint;
BEGIN
  SELECT m.id INTO STRICT member FROM public.directory_memberships m
    JOIN public.directory_people p ON p.id=m.person_id WHERE m.junta_id=scope AND p.account_id=resident AND m.ended_at IS NULL;
  PERFORM public.directory_save_member(scope,member,jsonb_build_object(
    'name','Persona con traslado de prueba','phone','912341234','household_id','44444444-4444-4444-8444-444444444444'));
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=resident AND name='Persona con traslado de prueba'
       AND phone='912341234' AND household_id='44444444-4444-4444-8444-444444444444') THEN
    RAISE EXCEPTION 'The linked legacy profile did not follow a new residence or contact';
  END IF;
  PERFORM public.directory_end_membership(scope,member,'Baja de prueba del directorio');
  PERFORM set_config('request.jwt.claim.sub',resident::text,true);
  IF public.is_active_member() OR NOT public.junta_can(scope,'community.publish') THEN
    RAISE EXCEPTION 'Legacy affiliation and independent mandate did not diverge as expected';
  END IF;
  PERFORM set_config('request.jwt.claim.sub','d4e2996d-de12-4f21-a497-2215ebdde704',true);
  PERFORM public.directory_readmit_member(scope,member,timezone('America/Santiago',now())::date);
  IF (SELECT count(*) FROM public.directory_affiliation_history(scope,member))<>2 THEN RAISE EXCEPTION 'Affiliation history lost'; END IF;

  doc:=public.office_save_document(scope,NULL,'Acta interna de prueba','Actas',scope::text||'/secretaria/11a48102-f538-4b73-b56c-454d70078343.pdf','acta.pdf');
  SELECT v.id INTO STRICT version FROM public.office_document_versions v WHERE v.document_id=doc;
  IF EXISTS(SELECT 1 FROM public.office_public_file('due-test-junta',doc)) THEN RAISE EXCEPTION 'Draft leaked'; END IF;
  PERFORM public.office_document_state(scope,doc,'publish',version);
  IF NOT EXISTS(SELECT 1 FROM public.office_public_file('due-test-junta',doc)) THEN RAISE EXCEPTION 'Approved publication missing'; END IF;
  PERFORM public.office_document_state(scope,doc,'withdraw',NULL);
  PERFORM public.office_document_state(scope,doc,'archive',NULL);
  IF EXISTS(SELECT 1 FROM public.office_public_file('due-test-junta',doc)) THEN RAISE EXCEPTION 'Withdrawn file remained visible'; END IF;

  INSERT INTO public.transactions(junta_id,type,description,amount,date,created_by,account_code,category)
  VALUES(scope,'ingreso','Prueba de caja',2400,CURRENT_DATE,auth.uid(),'cash','aportes') RETURNING id INTO movement;
  PERFORM public.office_attach_cash_file(scope,movement,scope::text||'/caja/d430f620-ed12-4bf6-a7f7-4dc2484b5896.pdf','respaldo.pdf');
  reversal:=public.office_reverse_cash_movement(scope,movement,'Rectificación del registro');
  IF reversal IS DISTINCT FROM public.office_reverse_cash_movement(scope,movement,'Reintento de la rectificación')
    OR (SELECT sum(net_amount) FROM public.transactions WHERE id IN(movement,reversal))<>0 THEN
    RAISE EXCEPTION 'Cash reversal was not idempotent and balanced';
  END IF;
  PERFORM public.office_save_report_draft(scope,'Rendición de prueba',CURRENT_DATE,CURRENT_DATE,true,'Síntesis de actividades');
END
$$;
RESET ROLE;
ROLLBACK;
SELECT 'Operational directory, sandbox provider and office checks passed';
