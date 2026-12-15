CREATE TABLE juntapp_private.guest_mp_sandbox_merchants (
  junta_id uuid PRIMARY KEY REFERENCES public.juntas(id),
  merchant_id bigint NOT NULL CHECK (merchant_id>0)
);
ALTER TABLE juntapp_private.guest_mp_sandbox_merchants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON juntapp_private.guest_mp_sandbox_merchants FROM PUBLIC,anon,authenticated,service_role;

ALTER TABLE juntapp_private.guest_due_intents
  ADD COLUMN provider text NOT NULL DEFAULT 'simulated' CHECK (provider IN ('simulated','mp_sandbox')),
  ADD COLUMN merchant_id bigint CHECK (merchant_id IS NULL OR merchant_id>0),
  ADD COLUMN receipt_digest text CHECK (receipt_digest IS NULL OR receipt_digest ~ '^[a-f0-9]{64}$'),
  ADD COLUMN provider_state text,
  ADD CONSTRAINT guest_merchant_matches_provider CHECK ((provider='mp_sandbox')=(merchant_id IS NOT NULL)),
  ADD CONSTRAINT guest_provider_required_key CHECK (provider='simulated' OR receipt_digest IS NOT NULL);

UPDATE juntapp_private.guest_due_intents SET receipt_digest=session_digest WHERE receipt_digest IS NULL;
CREATE INDEX guest_receipt_recovery ON juntapp_private.guest_due_intents(receipt_digest,expires_at DESC);
ALTER TABLE juntapp_private.guest_due_intents DROP CONSTRAINT guest_due_intents_session_digest_period_key_key;
CREATE UNIQUE INDEX guest_intent_owner_selection ON juntapp_private.guest_due_intents(session_digest,period_key,provider,receipt_digest);

-- The separate PostgREST request commits this counter before settlement.
CREATE FUNCTION public.guest_consume_household_budget(p_slug text,p_session text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  target record;
  accepted boolean;
BEGIN
  SELECT * INTO target FROM juntapp_private.pay_session_target(p_slug,p_session);
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT allowed INTO accepted FROM public.consume_rate_limit('guest-household:'||target.household_id,8,60);
  RETURN accepted;
END
$$;

CREATE FUNCTION public.guest_checkout_available(p_slug text,p_merchant bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS(SELECT 1 FROM juntapp_private.guest_mp_sandbox_merchants m JOIN public.juntas j ON j.id=m.junta_id
    JOIN public.website_pages w ON w.junta_id=j.id WHERE j.slug=p_slug AND w.published
      AND m.merchant_id=p_merchant AND j.subscription_plan='juntapp_web' AND public.portal_entitled(j.id))
$$;

CREATE FUNCTION public.guest_reserve_checkout(p_slug text,p_session text,p_receipt text,p_periods date[],p_expected bigint,p_provider text,p_merchant bigint DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE target record;
DECLARE periods date[];
DECLARE previous public.due_payment_batches%ROWTYPE;
DECLARE batch uuid;
DECLARE reference uuid;
DECLARE total bigint;
DECLARE expires timestamptz;

BEGIN
  SELECT * INTO target FROM juntapp_private.pay_session_target(p_slug,p_session);
  IF NOT FOUND OR p_receipt IS NULL OR p_receipt !~ '^[a-f0-9]{64}$' OR p_provider IS NULL
    OR (p_provider='simulated' AND NOT EXISTS(SELECT 1 FROM juntapp_private.guest_sandbox_juntas j WHERE j.junta_id=target.junta_id))
    OR (p_provider='mp_sandbox' AND NOT EXISTS(SELECT 1 FROM juntapp_private.guest_mp_sandbox_merchants j WHERE j.junta_id=target.junta_id AND j.merchant_id=p_merchant))
    OR p_provider NOT IN ('simulated','mp_sandbox')
    OR NOT EXISTS (SELECT 1 FROM public.juntas j WHERE j.id=target.junta_id AND j.subscription_plan='juntapp_web') THEN RETURN NULL; END IF;
  PERFORM public.pay_pass_quote(p_slug,p_session,p_periods);
  IF p_expected IS NULL OR p_expected<=0 THEN RAISE EXCEPTION 'Confirma el monto de la operación' USING ERRCODE='22023'; END IF;
  SELECT array_agg(p ORDER BY p) INTO periods FROM unnest(p_periods) p;
  PERFORM pg_advisory_xact_lock(hashtextextended('dues-rate:'||target.junta_id,0));
  PERFORM pg_advisory_xact_lock(hashtextextended(target.junta_id||':'||target.household_id,0));

  SELECT b.* INTO previous FROM juntapp_private.guest_due_intents i
    JOIN public.due_payment_batches b ON b.id=i.batch_id
  WHERE i.session_digest=p_session AND i.period_key=periods AND i.provider=p_provider AND i.receipt_digest=p_receipt;
  IF FOUND THEN
    SELECT public_reference INTO reference FROM juntapp_private.guest_due_intents WHERE batch_id=previous.id;
    IF previous.total_amount<>p_expected THEN
      RAISE EXCEPTION 'El monto cambió. Vuelve a cotizar' USING ERRCODE='22023';
    END IF;
    RETURN jsonb_build_object('operation',reference,'amount',previous.total_amount,'state',previous.status);
  END IF;

  PERFORM juntapp_private.expire_guest_due_reservations(target.junta_id,target.household_id);
  BEGIN
    batch:=public.create_due_payment_batch_internal(target.junta_id,target.household_id,periods,
      'guest:'||md5(p_provider||':'||p_receipt||':'||p_session||':'||array_to_string(periods,',')),NULL);
  EXCEPTION WHEN raise_exception THEN
    RAISE EXCEPTION 'No podemos cobrar esa selección. Prueba otro período' USING ERRCODE='22023';
  END;
  SELECT total_amount INTO total FROM public.due_payment_batches WHERE id=batch;
  IF total<>p_expected THEN
    RAISE EXCEPTION 'El monto cambió. Vuelve a cotizar' USING ERRCODE='22023';
  END IF;
  expires:=now()+CASE WHEN p_provider='mp_sandbox' THEN interval '30 minutes' ELSE interval '10 minutes' END;
  INSERT INTO juntapp_private.guest_due_intents(batch_id,session_digest,period_key,channel,expires_at,receipt_digest,provider,merchant_id)
  VALUES(batch,p_session,periods,target.channel,expires,p_receipt,p_provider,p_merchant) RETURNING public_reference INTO reference;
  RETURN jsonb_build_object('operation',reference,'amount',total,'state','pending');
END
$$;


CREATE OR REPLACE FUNCTION public.guest_due_checkout(p_slug text,p_session text,p_periods date[],p_expected bigint)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  SELECT public.guest_reserve_checkout(p_slug,p_session,p_session,p_periods,p_expected,'simulated')
$$;

ALTER FUNCTION public.guest_due_result(text,text,uuid,text) SET SCHEMA juntapp_private;
REVOKE ALL ON FUNCTION juntapp_private.guest_due_result(text,text,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.guest_due_result(p_slug text,p_session text,p_operation uuid,p_decision text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  SELECT juntapp_private.guest_due_result(p_slug,p_session,p_operation,p_decision)
  FROM juntapp_private.guest_due_intents i
  WHERE i.public_reference=p_operation AND i.provider='simulated' AND i.session_digest=p_session
$$;

CREATE FUNCTION public.guest_checkout_status(p_slug text,p_receipt text,p_operation uuid DEFAULT NULL,p_simulate boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE selection record;
BEGIN
  SELECT i.*, b.status,b.total_amount,b.confirmed_at,b.mercadopago_payment_id
  INTO selection
  FROM juntapp_private.guest_due_intents i
  JOIN public.due_payment_batches b ON b.id=i.batch_id JOIN public.juntas j ON j.id=b.junta_id
  WHERE j.slug=p_slug AND i.receipt_digest=p_receipt AND (p_operation IS NULL OR i.public_reference=p_operation)
    AND i.expires_at+interval '24 hours'>now()
  ORDER BY i.expires_at DESC,i.public_reference LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF selection.provider='simulated' THEN
    RETURN juntapp_private.guest_due_result(p_slug,selection.session_digest,selection.public_reference,
      CASE WHEN p_simulate THEN 'approved' END);
  END IF;
  IF p_simulate THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('operation',selection.public_reference,'amount',selection.total_amount,'provider',selection.provider,
    'state',CASE WHEN selection.status='approved' AND selection.provider_state='charged_back' THEN 'review'
      WHEN selection.status='approved' THEN selection.status
      WHEN selection.status='refunded' OR selection.provider_state='refunded' THEN 'refunded'
      WHEN selection.provider_state IN ('partial_refund','charged_back','unapplied') THEN 'review'
      WHEN selection.expires_at<=now() THEN 'expired'
      WHEN selection.provider_state='pending' THEN 'processing'
      ELSE selection.status END,
    'receipt',CASE WHEN selection.status='approved' AND selection.provider_state='approved' THEN
      jsonb_build_object('reference',selection.mercadopago_payment_id,'confirmedAt',selection.confirmed_at,
        'periods',selection.period_key,'amount',selection.total_amount) END);
END
$$;

CREATE FUNCTION public.guest_mp_checkout_context(p_slug text,p_receipt text,p_operation uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object('id',b.id,'amount',b.total_amount,'state',b.status,'merchant',i.merchant_id,
    'createdAt',b.created_at,'expiresAt',i.expires_at,'preference',b.mercadopago_preference_id,'checkout',b.checkout_url,
    'providerState',i.provider_state)
  FROM juntapp_private.guest_due_intents i JOIN public.due_payment_batches b ON b.id=i.batch_id
    JOIN public.juntas j ON j.id=b.junta_id
  WHERE i.provider='mp_sandbox' AND i.public_reference=p_operation AND i.receipt_digest=p_receipt
    AND i.expires_at+interval '24 hours'>now() AND j.slug=p_slug
$$;

CREATE FUNCTION public.guest_mp_claim(p_slug text,p_receipt text,p_operation uuid,p_merchant bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE ctx jsonb;
DECLARE requested record;
BEGIN
  ctx:=public.guest_mp_checkout_context(p_slug,p_receipt,p_operation);
  IF ctx IS NULL OR (ctx->>'merchant')::bigint IS DISTINCT FROM p_merchant
    OR (ctx->>'expiresAt')::timestamptz<=now() OR NOT public.guest_checkout_available(p_slug,p_merchant) THEN
    RAISE EXCEPTION 'La operación expiró o no está habilitada' USING ERRCODE='22023';
  END IF;
  SELECT * INTO requested FROM juntapp_private.pay_session_target(p_slug,(
    SELECT session_digest FROM juntapp_private.guest_due_intents WHERE public_reference=p_operation
  ));
  -- The initial preference requires a valid selection. Retrying an uncertain
  -- provider request only replays the lease and its original idempotency key.
  IF NOT FOUND AND ctx->>'state'='pending' THEN
    RAISE EXCEPTION 'Vuelve a elegir tu domicilio para iniciar un cobro' USING ERRCODE='22023';
  END IF;
  RETURN public.claim_due_batch_checkout((ctx->>'id')::uuid,NULL);
END
$$;

CREATE FUNCTION public.guest_mp_record_payment(
 p_operation uuid,p_merchant bigint,p_payment text,p_status text,p_amount bigint,p_currency text,
 p_live boolean,p_confirmed timestamptz,p_refunded bigint DEFAULT 0
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE b public.due_payment_batches%ROWTYPE;
DECLARE intent juntapp_private.guest_due_intents%ROWTYPE;
DECLARE receipt_state text;
BEGIN
  SELECT * INTO intent FROM juntapp_private.guest_due_intents i WHERE i.public_reference=p_operation AND i.provider='mp_sandbox';
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO STRICT b FROM public.due_payment_batches WHERE id=intent.batch_id;
  IF intent.merchant_id IS DISTINCT FROM p_merchant OR b.total_amount IS DISTINCT FROM p_amount OR p_currency IS DISTINCT FROM 'CLP'
    OR p_live IS DISTINCT FROM false OR p_payment IS NULL OR p_payment !~ '^[0-9]{1,24}$' OR b.checkout_attempt<1 THEN
    RAISE EXCEPTION 'El proveedor no coincide con la operación de prueba' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(b.junta_id||':'||b.household_id,0));
  SELECT * INTO STRICT b FROM public.due_payment_batches WHERE id=intent.batch_id FOR UPDATE;
  IF p_status IN ('approved','refunded') AND p_confirmed IS NULL THEN
    RAISE EXCEPTION 'El proveedor no acredita la fecha del pago' USING ERRCODE='22023';
  END IF;
  IF p_status='approved' AND p_refunded=0 THEN
    PERFORM public.record_approved_due_payment_batch(b.id,p_payment,p_confirmed);
    SELECT state INTO receipt_state FROM public.due_provider_receipts
      WHERE junta_id=b.junta_id AND provider_payment_id=p_payment AND batch_id=b.id;
    UPDATE juntapp_private.guest_due_intents SET provider_state=CASE WHEN receipt_state='applied' THEN 'approved' ELSE receipt_state END
      WHERE batch_id=b.id AND provider_state IS DISTINCT FROM 'charged_back'
        AND (b.status<>'approved' OR b.mercadopago_payment_id=p_payment);
  ELSIF p_status='refunded' AND p_refunded=p_amount THEN
    -- Preserve the provider's confirmed timestamp, including refund-first events.
    PERFORM public.record_due_provider_receipt(b.id,NULL,p_payment,p_confirmed,true);
    UPDATE juntapp_private.guest_due_intents SET provider_state='refunded'
      WHERE batch_id=b.id AND (b.mercadopago_payment_id IS NULL OR b.mercadopago_payment_id=p_payment);
  ELSIF p_status='charged_back' OR p_refunded>0 THEN
    UPDATE juntapp_private.guest_due_intents
      SET provider_state=CASE WHEN p_status='charged_back' THEN 'charged_back' ELSE 'partial_refund' END
      WHERE batch_id=b.id AND (b.mercadopago_payment_id IS NULL OR b.mercadopago_payment_id=p_payment);
  ELSIF p_status IN ('in_process','authorized','pending','rejected','cancelled') AND b.status NOT IN ('approved','refunded') THEN
    UPDATE juntapp_private.guest_due_intents
      SET provider_state=CASE WHEN p_status IN ('in_process','authorized','pending') THEN 'pending' ELSE 'retry' END
      WHERE batch_id=b.id AND (provider_state IS NULL OR provider_state='retry' OR p_status IN ('in_process','authorized','pending'));
  END IF;
  RETURN true;
END
$$;

-- An uncreated reservation is safe to expire. A checkout with a provider lease
-- remains reserved until the provider's expiration and settlement can be verified.
CREATE FUNCTION public.guest_mp_close_expired(p_slug text,p_receipt text,p_operation uuid,p_merchant bigint,p_preference text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE b public.due_payment_batches%ROWTYPE;
DECLARE ctx jsonb;
BEGIN
  ctx:=public.guest_mp_checkout_context(p_slug,p_receipt,p_operation);
  IF ctx IS NULL OR (ctx->>'merchant')::bigint IS DISTINCT FROM p_merchant OR ctx->>'preference' IS DISTINCT FROM p_preference
    OR (ctx->>'expiresAt')::timestamptz>now() THEN RETURN false; END IF;
  SELECT * INTO STRICT b FROM public.due_payment_batches WHERE id=(ctx->>'id')::uuid;
  PERFORM pg_advisory_xact_lock(hashtextextended(b.junta_id||':'||b.household_id,0));
  UPDATE public.due_payment_batches SET status='rejected',updated_at=now() WHERE id=b.id
    AND status='preference_created' AND mercadopago_preference_id IS NOT DISTINCT FROM p_preference
    AND NOT EXISTS(SELECT 1 FROM juntapp_private.guest_due_intents i WHERE i.batch_id=b.id
      AND i.provider_state IN ('partial_refund','charged_back','unapplied'));
  RETURN FOUND;
END
$$;

REVOKE ALL ON FUNCTION public.guest_consume_household_budget(text,text),public.guest_checkout_available(text,bigint),
  public.guest_reserve_checkout(text,text,text,date[],bigint,text,bigint),public.guest_checkout_status(text,text,uuid,boolean),
  public.guest_mp_checkout_context(text,text,uuid),public.guest_mp_claim(text,text,uuid,bigint),
  public.guest_mp_record_payment(uuid,bigint,text,text,bigint,text,boolean,timestamptz,bigint),
  public.guest_mp_close_expired(text,text,uuid,bigint,text),public.guest_due_result(text,text,uuid,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.guest_consume_household_budget(text,text),public.guest_checkout_available(text,bigint),
  public.guest_reserve_checkout(text,text,text,date[],bigint,text,bigint),public.guest_checkout_status(text,text,uuid,boolean),
  public.guest_mp_checkout_context(text,text,uuid),public.guest_mp_claim(text,text,uuid,bigint),
  public.guest_mp_record_payment(uuid,bigint,text,text,bigint,text,boolean,timestamptz,bigint),
  public.guest_mp_close_expired(text,text,uuid,bigint,text),public.guest_due_result(text,text,uuid,text)
  TO service_role;
