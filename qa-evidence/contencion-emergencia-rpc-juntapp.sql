-- Proposed standalone containment. Apply only with production authorization.
-- Existing Next.js payment, OAuth and Superadmin routes use service_role.
BEGIN;

REVOKE EXECUTE ON FUNCTION
  public.create_due_payment_batch(uuid, uuid, date[], text, uuid),
  public.record_manual_due_payment_batch(uuid, uuid, date[], text, uuid),
  public.record_approved_due_payment_batch(uuid, text, timestamptz),
  public.record_refunded_due_payment_batch(uuid, text),
  public.record_approved_member_due(uuid, text, timestamptz),
  public.record_refunded_member_due(uuid, text),
  public.store_mercadopago_junta_account(uuid, bigint, text, text, text, timestamptz, text),
  public.get_mercadopago_junta_account(uuid, text),
  public.superadmin_member_counts(),
  public.superadmin_due_summary(timestamptz),
  public.superadmin_treasury_summary(date, date),
  public.consume_rate_limit(text, integer, integer)
FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  routine record;
  checked integer := 0;
BEGIN
  FOR routine IN
    SELECT p.oid, p.proname
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN (
      'create_due_payment_batch', 'record_manual_due_payment_batch', 'record_approved_due_payment_batch',
      'record_refunded_due_payment_batch', 'record_approved_member_due', 'record_refunded_member_due',
      'store_mercadopago_junta_account', 'get_mercadopago_junta_account', 'superadmin_member_counts',
      'superadmin_due_summary', 'superadmin_treasury_summary', 'consume_rate_limit'
    )
  LOOP
    IF has_function_privilege('anon', routine.oid, 'EXECUTE')
       OR has_function_privilege('authenticated', routine.oid, 'EXECUTE')
       OR NOT has_function_privilege('service_role', routine.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'Permisos inesperados para %', routine.oid::regprocedure;
    END IF;
    checked := checked + 1;
  END LOOP;
  IF checked <> 12 THEN RAISE EXCEPTION 'Se esperaban 12 firmas, se encontraron %', checked; END IF;
END;
$$;

COMMIT;
