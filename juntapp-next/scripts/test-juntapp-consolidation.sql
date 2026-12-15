\set ON_ERROR_STOP on
BEGIN;
SELECT set_config('request.jwt.claim.role','service_role',true);
INSERT INTO juntapp_private.guest_test_installation
  SELECT system_identifier::text,current_database(),'local' FROM pg_control_system();
-- Use the existing disposable financial fixture plus a new household.
INSERT INTO public.households(id,junta_id,address,normalized_address,created_at)
VALUES ('1eb2f1ad-8eaa-452b-8fe1-ce77634c90ab','11111111-1111-4111-8111-111111111111','Pasaje de la Prueba 842','pasaje de la prueba 842',now());
UPDATE public.juntas SET subscription_plan='juntapp_web' WHERE id='11111111-1111-4111-8111-111111111111';
INSERT INTO juntapp_private.guest_sandbox_juntas VALUES ('11111111-1111-4111-8111-111111111111');

SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claim.sub','',true), set_config('request.jwt.claim.role','service_role',true);
DO $$
DECLARE
  scope constant uuid:='11111111-1111-4111-8111-111111111111';
  home constant uuid:='1eb2f1ad-8eaa-452b-8fe1-ce77634c90ab';
  slug constant text:='due-test-junta';
  address_label constant text:='Pasaje de la Prueba 842';
  today date:=date_trunc('month',now() AT TIME ZONE 'America/Santiago')::date;
  months date[]:=ARRAY[today,(today+interval '1 month')::date];
  token text:=repeat('9',64);
  another text:=repeat('8',64);
  operation jsonb;
  reference uuid;
  total bigint;
BEGIN
  IF EXISTS(SELECT 1 FROM public.search_pay_addresses(slug,'Prueba')) OR
     NOT EXISTS(SELECT 1 FROM public.search_pay_addresses(slug,'pruéba 842') WHERE search_pay_addresses.address=address_label) THEN
    RAISE EXCEPTION 'Address search accepted an enumeration or missed a unique match';
  END IF;
  IF NOT public.open_pay_address(slug,address_label,token) OR NOT public.open_pay_address(slug,address_label,another) THEN
    RAISE EXCEPTION 'Guest sessions could not open';
  END IF;
  IF public.pay_pass_quote(slug,token) ?| ARRAY['periods','currentPaid','household_id','amount'] THEN
    RAISE EXCEPTION 'Opening a payment exposed a household state or history';
  END IF;
  total:=(public.pay_pass_quote(slug,token,months)->>'amount')::bigint;
  BEGIN
    PERFORM public.guest_due_checkout(slug,token,months,total-1);
    RAISE EXCEPTION 'An altered amount reserved a batch';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  operation:=public.guest_due_checkout(slug,token,months,total);
  reference:=(operation->>'operation')::uuid;
  IF reference IS NULL OR operation->>'state'<>'pending' OR
    reference IS DISTINCT FROM (public.guest_due_checkout(slug,token,months,total)->>'operation')::uuid THEN
    RAISE EXCEPTION 'Guest intent did not reserve idempotently';
  END IF;
  BEGIN
    PERFORM public.guest_due_checkout(slug,another,months,total);
    RAISE EXCEPTION 'Two guest sessions reserved the same periods';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  IF public.guest_due_result(slug,another,reference) IS NOT NULL OR public.guest_due_result('due-test-junta-b',token,reference) IS NOT NULL THEN
    RAISE EXCEPTION 'Guest operation disclosed outside of its session or organization';
  END IF;
  IF public.guest_due_result(slug,token,reference)->>'state'<>'pending' THEN
    RAISE EXCEPTION 'Reading the browser result accredited a pending operation';
  END IF;
  operation:=public.guest_due_result(slug,token,reference,'approved');
  IF operation->>'state' IS DISTINCT FROM 'approved' THEN RAISE EXCEPTION 'Guest provider result: %',operation; END IF;
  operation:=public.guest_due_result(slug,token,reference,'approved');
  IF operation->>'state' IS DISTINCT FROM 'approved' OR
     (SELECT count(*) FROM public.due_provider_receipts WHERE junta_id=scope AND household_id=home AND state='applied')<>1 OR
     (SELECT count(*) FROM public.member_dues WHERE junta_id=scope AND household_id=home AND status='paid' AND profile_id IS NULL)<>2 THEN
    RAISE EXCEPTION 'Guest provider outcome did not apply exactly once to both periods';
  END IF;
  operation:=public.guest_due_result(slug,token,reference,'refunded');
  IF operation->>'state' IS DISTINCT FROM 'refunded' THEN RAISE EXCEPTION 'Guest refund result: %',operation; END IF;
  operation:=public.guest_due_result(slug,token,reference,'approved');
  IF operation->>'state' IS DISTINCT FROM 'refunded' OR
     (SELECT count(*) FROM public.member_dues WHERE junta_id=scope AND household_id=home AND status='refunded')<>2 THEN
    RAISE EXCEPTION 'Refund lost its final state after provider retries';
  END IF;
END;
$$;
RESET ROLE;
ROLLBACK;
SELECT 'guest dues reservations, privacy, retries and accounting passed';



BEGIN;
ALTER TABLE auth.users DISABLE TRIGGER USER;
INSERT INTO auth.users(id,email,aud,role,raw_app_meta_data)
VALUES ('1cb4342d-3d27-4512-8c33-65e6c074deb9','mandate-president@example.invalid','authenticated','authenticated','{}'),
       ('df76cd05-7db7-47e6-94df-28825223c735','mandate-delegate@example.invalid','authenticated','authenticated','{}');
ALTER TABLE auth.users ENABLE TRIGGER USER;
INSERT INTO public.junta_mandates(junta_id,account_id,position,source)
VALUES ('11111111-1111-4111-8111-111111111111','1cb4342d-3d27-4512-8c33-65e6c074deb9','presidente','mandate'),
       ('11111111-1111-4111-8111-111111111111','df76cd05-7db7-47e6-94df-28825223c735','secretario','mandate'),
       ('99999999-9999-4999-8999-999999999999','df76cd05-7db7-47e6-94df-28825223c735','dirigente','mandate');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','1cb4342d-3d27-4512-8c33-65e6c074deb9',true),
       set_config('request.jwt.claim.role','authenticated',true);
DO $$
DECLARE scope constant uuid:='11111111-1111-4111-8111-111111111111';
DECLARE delegate constant uuid:='df76cd05-7db7-47e6-94df-28825223c735';
BEGIN
  BEGIN
    PERFORM public.configure_junta_mandate(scope,delegate,'secretario',NULL,ARRAY['finance.connect'],false);
    RAISE EXCEPTION 'Nondelegable payment connection privilege was assigned';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.change_junta_mandate(scope,delegate,'presidente');
    RAISE EXCEPTION 'The legacy RPC bypassed transfer confirmation';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  PERFORM public.configure_junta_mandate(scope,delegate,'secretario',now()+interval '1 day',
    ARRAY['roster.read','finance.manual'],false);
END;
$$;

SELECT set_config('request.jwt.claim.sub','df76cd05-7db7-47e6-94df-28825223c735',true);
DO $$
DECLARE scope constant uuid:='11111111-1111-4111-8111-111111111111';
BEGIN
  IF (SELECT count(*) FROM public.my_junta_mandates())<>2 OR
    NOT public.junta_can(scope,'finance.manual') OR public.junta_can(scope,'finance.reverse') OR
    public.junta_can(scope,'community.publish') OR public.junta_can(scope,'mandates.manage') THEN
    RAISE EXCEPTION 'Tenant or operational capabilities incorrect for profile-free delegate';
  END IF;
  BEGIN
    INSERT INTO public.announcements(junta_id,title,content,author,category)
    VALUES(scope,'Prueba de publicación','Contenido sintético de prueba','Directiva','general');
    RAISE EXCEPTION 'RLS let a finance delegate publish';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;

SELECT set_config('request.jwt.claim.sub','1cb4342d-3d27-4512-8c33-65e6c074deb9',true);
SELECT public.configure_junta_mandate('11111111-1111-4111-8111-111111111111',
  'df76cd05-7db7-47e6-94df-28825223c735','presidente',NULL,NULL,true);
DO $$
BEGIN
  IF public.junta_can('11111111-1111-4111-8111-111111111111','mandates.manage') THEN
    RAISE EXCEPTION 'Former president retained permission in the existing session';
  END IF;
END;
$$;

RESET ROLE;
UPDATE auth.users SET banned_until=now()+interval '1 day' WHERE id='df76cd05-7db7-47e6-94df-28825223c735';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','df76cd05-7db7-47e6-94df-28825223c735',true);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.my_junta_mandates()) THEN
    RAISE EXCEPTION 'Banned account retained its effective mandates';
  END IF;
END;
$$;
RESET ROLE;
ROLLBACK;
SELECT 'effective mandates and live revocation passed';
