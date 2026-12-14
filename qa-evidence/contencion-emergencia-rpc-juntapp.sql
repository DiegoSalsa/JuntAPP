-- Standalone containment for the schema deployed by c6dda2b.
-- The containing transaction aborts on missing signatures or unexpected grants.
BEGIN;
SET LOCAL search_path = pg_catalog, public, pg_temp;

DO $$
DECLARE
  service_only constant regprocedure[] := ARRAY[
    'public.create_due_payment_batch(uuid,uuid,date[],text,uuid)'::regprocedure,
    'public.claim_due_batch_checkout(uuid,text)'::regprocedure,
    'public.complete_due_batch_checkout(uuid,integer,text,text,timestamptz)'::regprocedure,
    'public.record_manual_due_payment_batch(uuid,uuid,date[],text,uuid)'::regprocedure,
    'public.reverse_manual_household_dues(uuid,uuid,date[],uuid)'::regprocedure,
    'public.set_manual_household_due(uuid,uuid,text,text)'::regprocedure,
    'public.assert_due_manual_actor(uuid,uuid)'::regprocedure,
    'public.refresh_household_due_status(uuid)'::regprocedure,
    'public.due_amount_for_period(uuid,date)'::regprocedure,
    'public.record_approved_due_payment_batch(uuid,text,timestamptz)'::regprocedure,
    'public.record_refunded_due_payment_batch(uuid,text)'::regprocedure,
    'public.record_approved_member_due(uuid,text,timestamptz)'::regprocedure,
    'public.record_refunded_member_due(uuid,text)'::regprocedure,
    'public.record_due_provider_receipt(uuid,uuid,text,timestamptz,boolean)'::regprocedure,
    'public.upsert_mercadopago_operation(jsonb)'::regprocedure,
    'public.store_mercadopago_junta_account(uuid,bigint,text,text,text,timestamptz,text)'::regprocedure,
    'public.get_mercadopago_junta_account(uuid,text)'::regprocedure,
    'public.superadmin_member_counts()'::regprocedure,
    'public.superadmin_due_summary(timestamptz)'::regprocedure,
    'public.superadmin_treasury_summary(date,date)'::regprocedure,
    'public.consume_rate_limit(text,integer,integer)'::regprocedure,
    'public.consume_member_invitation(uuid,text,text,uuid)'::regprocedure
  ];
  public_site constant regprocedure[] := ARRAY[
    'public.get_public_website(text)'::regprocedure,
    'public.list_public_websites()'::regprocedure
  ];
  routine regprocedure;
BEGIN
  FOREACH routine IN ARRAY service_only LOOP
    IF NOT has_function_privilege('service_role', routine, 'EXECUTE') THEN
      RAISE EXCEPTION 'Permiso de servicio ausente antes de la intervención: %', routine;
    END IF;
  END LOOP;

  FOREACH routine IN ARRAY service_only LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', routine);
    IF has_function_privilege('anon', routine, 'EXECUTE')
       OR has_function_privilege('authenticated', routine, 'EXECUTE')
       OR NOT has_function_privilege('service_role', routine, 'EXECUTE')
       OR EXISTS (
         SELECT 1 FROM pg_proc p CROSS JOIN LATERAL
           aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) AS acl
         WHERE p.oid = routine AND acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
       ) THEN
      RAISE EXCEPTION 'Permisos inesperados después de contener %', routine;
    END IF;
  END LOOP;

  FOREACH routine IN ARRAY public_site LOOP
    IF NOT has_function_privilege('anon', routine, 'EXECUTE')
       OR NOT has_function_privilege('authenticated', routine, 'EXECUTE') THEN
      RAISE EXCEPTION 'RPC pública de sitios fuera de servicio: %', routine;
    END IF;
  END LOOP;
  RAISE NOTICE 'Contención verificada para % firmas de servicio y % funciones públicas',
    cardinality(service_only), cardinality(public_site);
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
