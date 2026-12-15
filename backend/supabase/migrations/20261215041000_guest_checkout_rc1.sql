-- Deliberately empty. Test enrollment is bound to both this physical cluster and database.
CREATE TABLE juntapp_private.guest_test_installation (
  cluster_id text NOT NULL,
  database_name name NOT NULL,
  mode text NOT NULL CHECK (mode IN ('local','staging')),
  PRIMARY KEY(cluster_id,database_name)
);
CREATE TABLE juntapp_private.guest_live_merchants (
  junta_id uuid PRIMARY KEY REFERENCES public.juntas(id),
  merchant_id bigint NOT NULL CHECK (merchant_id>0),
  cluster_id text NOT NULL,
  database_name name NOT NULL,
  accept_new boolean NOT NULL DEFAULT false,
  reconcile boolean NOT NULL DEFAULT false,
  CHECK (NOT accept_new OR reconcile)
);
ALTER TABLE juntapp_private.guest_test_installation ENABLE ROW LEVEL SECURITY;
ALTER TABLE juntapp_private.guest_live_merchants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON juntapp_private.guest_test_installation,juntapp_private.guest_live_merchants
  FROM PUBLIC,anon,authenticated,service_role;

ALTER TABLE juntapp_private.guest_due_intents DROP CONSTRAINT guest_due_intents_provider_check,
  DROP CONSTRAINT guest_merchant_matches_provider, DROP CONSTRAINT guest_provider_required_key;
ALTER TABLE juntapp_private.guest_due_intents ADD CONSTRAINT guest_due_intents_provider_check
  CHECK (provider IN ('simulated','mp_sandbox','mp_live')),
  ADD CONSTRAINT guest_merchant_matches_provider CHECK ((provider<>'simulated')=(merchant_id IS NOT NULL)),
  ADD CONSTRAINT guest_provider_required_key CHECK (provider='simulated' OR receipt_digest IS NOT NULL);

CREATE FUNCTION juntapp_private.guest_test_mode() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM juntapp_private.guest_test_installation WHERE database_name=current_database()) THEN
    RETURN NULL;
  END IF;
  RETURN (SELECT mode FROM juntapp_private.guest_test_installation
    WHERE database_name=current_database() AND cluster_id=(SELECT system_identifier::text FROM pg_control_system()));
END
$$;

CREATE FUNCTION juntapp_private.guest_provider_allowed(p_junta uuid,p_provider text,p_merchant bigint,p_new boolean)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT CASE p_provider
    WHEN 'simulated' THEN coalesce(juntapp_private.guest_test_mode()='local',false)
      AND EXISTS(SELECT 1 FROM juntapp_private.guest_sandbox_juntas WHERE junta_id=p_junta)
    WHEN 'mp_sandbox' THEN coalesce(juntapp_private.guest_test_mode() IN ('local','staging'),false)
      AND EXISTS(SELECT 1 FROM juntapp_private.guest_mp_sandbox_merchants WHERE junta_id=p_junta AND merchant_id=p_merchant)
    WHEN 'mp_live' THEN juntapp_private.guest_test_mode() IS NULL
      AND EXISTS(SELECT 1 FROM juntapp_private.guest_live_merchants m JOIN public.mercadopago_junta_accounts a USING(junta_id)
        WHERE m.junta_id=p_junta AND m.merchant_id=p_merchant AND a.mercadopago_user_id=m.merchant_id
          AND m.database_name=current_database() AND m.cluster_id=(SELECT system_identifier::text FROM pg_control_system())
          AND m.reconcile AND (NOT p_new OR m.accept_new))
    ELSE false
  END
$$;

CREATE FUNCTION public.guest_payment_portal(p_slug text,p_provider text,p_merchant bigint DEFAULT NULL,p_new boolean DEFAULT true)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object('junta',j.id,'slug',j.slug,'merchant',coalesce(p_merchant,m.merchant_id))
  FROM public.juntas j
  LEFT JOIN juntapp_private.guest_live_merchants m ON m.junta_id=j.id AND p_provider='mp_live'
  WHERE j.slug=p_slug
    AND (NOT p_new OR (j.subscription_plan='juntapp_web' AND public.portal_entitled(j.id)
      AND EXISTS(SELECT 1 FROM public.website_pages w WHERE w.junta_id=j.id AND w.published)))
    AND juntapp_private.guest_provider_allowed(j.id,p_provider,coalesce(p_merchant,m.merchant_id),p_new)
$$;

CREATE OR REPLACE FUNCTION public.guest_checkout_available(p_slug text,p_merchant bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT public.guest_payment_portal(p_slug,'mp_sandbox',p_merchant) IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION public.guest_reserve_checkout(p_slug text,p_session text,p_receipt text,p_periods date[],p_expected bigint,p_provider text,p_merchant bigint DEFAULT NULL)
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
    OR NOT juntapp_private.guest_provider_allowed(target.junta_id,p_provider,p_merchant,true)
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
  expires:=now()+CASE WHEN p_provider<>'simulated' THEN interval '30 minutes' ELSE interval '10 minutes' END;
  INSERT INTO juntapp_private.guest_due_intents(batch_id,session_digest,period_key,channel,expires_at,receipt_digest,provider,merchant_id)
  VALUES(batch,p_session,periods,target.channel,expires,p_receipt,p_provider,p_merchant) RETURNING public_reference INTO reference;
  RETURN jsonb_build_object('operation',reference,'amount',total,'state','pending');
END
$$;

ALTER FUNCTION juntapp_private.guest_due_result(text,text,uuid,text) RENAME TO guest_simulated_result_internal;
CREATE FUNCTION juntapp_private.guest_due_result(p_slug text,p_session text,p_operation uuid,p_decision text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  SELECT juntapp_private.guest_simulated_result_internal(p_slug,p_session,p_operation,p_decision)
  FROM juntapp_private.guest_due_intents i JOIN public.due_payment_batches b ON b.id=i.batch_id
  WHERE i.public_reference=p_operation AND i.provider='simulated'
    AND juntapp_private.guest_provider_allowed(b.junta_id,'simulated',NULL,false)
$$;
-- Rebind the existing public service wrapper after the internal function was renamed.
CREATE OR REPLACE FUNCTION public.guest_due_result(p_slug text,p_session text,p_operation uuid,p_decision text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  SELECT juntapp_private.guest_due_result(p_slug,p_session,p_operation,p_decision)
$$;

CREATE FUNCTION juntapp_private.guest_provider_context(p_operation uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object('id',b.id,'operation',i.public_reference,'junta',b.junta_id,'slug',j.slug,
    'provider',i.provider,'amount',b.total_amount,'state',b.status,'merchant',i.merchant_id,'createdAt',b.created_at,
    'expiresAt',i.expires_at,'attempt',b.checkout_attempt,'preference',b.mercadopago_preference_id,
    'providerState',i.provider_state,'checkout',b.checkout_url)
  FROM juntapp_private.guest_due_intents i JOIN public.due_payment_batches b ON b.id=i.batch_id
  JOIN public.juntas j ON j.id=b.junta_id
  WHERE i.public_reference=p_operation AND i.provider IN ('mp_sandbox','mp_live')
$$;

CREATE OR REPLACE FUNCTION public.guest_mp_checkout_context(p_slug text,p_receipt text,p_operation uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT juntapp_private.guest_provider_context(i.public_reference)
  FROM juntapp_private.guest_due_intents i JOIN public.due_payment_batches b ON b.id=i.batch_id
  JOIN public.juntas j ON j.id=b.junta_id
  WHERE i.public_reference=p_operation AND i.receipt_digest=p_receipt
    AND i.expires_at+interval '24 hours'>now() AND j.slug=p_slug
    AND juntapp_private.guest_provider_allowed(b.junta_id,i.provider,i.merchant_id,false)
$$;

CREATE OR REPLACE FUNCTION public.guest_mp_claim(p_slug text,p_receipt text,p_operation uuid,p_merchant bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE ctx jsonb;
DECLARE requested record;
BEGIN
  ctx:=public.guest_mp_checkout_context(p_slug,p_receipt,p_operation);
  IF ctx IS NULL OR (ctx->>'merchant')::bigint IS DISTINCT FROM p_merchant
    OR (ctx->>'expiresAt')::timestamptz<=now() OR NOT juntapp_private.guest_provider_allowed((ctx->>'junta')::uuid,ctx->>'provider',p_merchant,true) THEN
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

CREATE FUNCTION juntapp_private.guest_provider_payload(p_operation uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object('operation',i.public_reference,'amount',b.total_amount,'provider',i.provider,
    'state',CASE
      WHEN i.provider_state IN ('partial_refund','charged_back','unapplied','provider_exception') THEN 'review'
      WHEN b.status='refunded' OR i.provider_state='refunded' THEN 'refunded'
      WHEN b.status='approved' AND i.provider_state='approved' THEN 'approved'
      WHEN b.status='approved' THEN 'review'
      WHEN i.provider_state='pending' THEN 'processing'
      WHEN i.expires_at<=now() THEN 'expired'
      ELSE b.status END,
    'receipt',CASE WHEN b.status='approved' AND i.provider_state='approved' THEN
      jsonb_build_object('reference',b.mercadopago_payment_id,'confirmedAt',b.confirmed_at,'periods',i.period_key,'amount',b.total_amount) END)
  FROM juntapp_private.guest_due_intents i JOIN public.due_payment_batches b ON b.id=i.batch_id
  WHERE i.public_reference=p_operation AND i.provider IN ('mp_sandbox','mp_live')
$$;

CREATE OR REPLACE FUNCTION public.guest_checkout_status(p_slug text,p_receipt text,p_operation uuid DEFAULT NULL,p_simulate boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE selection record;
DECLARE payload jsonb;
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
  payload:=juntapp_private.guest_provider_payload(selection.public_reference);
  RETURN payload;
END
$$;

CREATE TABLE juntapp_private.guest_provider_observations (
  operation uuid NOT NULL REFERENCES juntapp_private.guest_due_intents(public_reference),
  payment text NOT NULL CHECK (payment ~ '^[0-9]{1,24}$'),
  state text NOT NULL,
  provider_updated_at timestamptz,
  observed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(operation,payment)
);
CREATE INDEX guest_provider_observations_by_payment ON juntapp_private.guest_provider_observations(payment,operation);
ALTER TABLE juntapp_private.guest_provider_observations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON juntapp_private.guest_provider_observations FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.guest_record_mp_observation(
  p_operation uuid,p_junta uuid,p_merchant bigint,p_payment text,p_status text,p_amount bigint,p_currency text,
  p_live boolean,p_confirmed timestamptz,p_refunded bigint,p_updated timestamptz DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE b public.due_payment_batches%ROWTYPE;
DECLARE intent juntapp_private.guest_due_intents%ROWTYPE;
DECLARE prior juntapp_private.guest_provider_observations%ROWTYPE;
DECLARE observed text;
DECLARE resulting text;
BEGIN
  SELECT * INTO intent FROM juntapp_private.guest_due_intents WHERE public_reference=p_operation;
  IF NOT FOUND OR intent.provider NOT IN ('mp_sandbox','mp_live') THEN RETURN false; END IF;
  SELECT * INTO STRICT b FROM public.due_payment_batches WHERE id=intent.batch_id;
  IF b.junta_id IS DISTINCT FROM p_junta OR intent.merchant_id IS DISTINCT FROM p_merchant
    OR NOT juntapp_private.guest_provider_allowed(b.junta_id,intent.provider,p_merchant,false)
    OR b.total_amount IS DISTINCT FROM p_amount OR p_currency IS DISTINCT FROM 'CLP'
    OR p_live IS DISTINCT FROM (intent.provider='mp_live') OR (p_live AND p_updated IS NULL)
    OR p_refunded IS NULL OR p_refunded<0 OR p_refunded>p_amount
    OR p_payment IS NULL OR p_payment !~ '^[0-9]{1,24}$' OR b.checkout_attempt<1 THEN
    RAISE EXCEPTION 'El proveedor no coincide con la operación' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(b.junta_id||':'||b.household_id,0));
  SELECT * INTO STRICT b FROM public.due_payment_batches WHERE id=intent.batch_id FOR UPDATE;
  SELECT * INTO STRICT intent FROM juntapp_private.guest_due_intents WHERE batch_id=b.id FOR UPDATE;
  SELECT * INTO prior FROM juntapp_private.guest_provider_observations WHERE operation=p_operation AND payment=p_payment;

  observed:=CASE
    WHEN p_status='refunded' AND p_refunded=p_amount THEN 'refunded'
    WHEN p_status='charged_back' THEN 'charged_back'
    WHEN p_status IN ('mediated','in_mediation') OR (p_status='refunded' AND p_refunded=0) THEN 'provider_exception'
    WHEN p_refunded>0 THEN 'partial_refund'
    WHEN p_status='approved' THEN 'approved'
    WHEN p_status IN ('in_process','authorized','pending') THEN 'pending'
    WHEN p_status IN ('rejected','cancelled','canceled') THEN 'retry'
    ELSE 'provider_exception' END;
  IF prior.state='refunded' OR (prior.provider_updated_at IS NOT NULL
      AND (p_updated IS NULL OR p_updated<prior.provider_updated_at))
    OR (prior.state IN ('partial_refund','charged_back','provider_exception') AND observed IN ('approved','pending','retry'))
    OR (prior.state=observed AND p_updated IS NOT DISTINCT FROM prior.provider_updated_at) THEN
    RETURN true;
  END IF;
  IF observed IN ('approved','refunded') AND p_confirmed IS NULL THEN
    RAISE EXCEPTION 'El proveedor no acredita la fecha del pago' USING ERRCODE='22023';
  END IF;

  INSERT INTO juntapp_private.guest_provider_observations(operation,payment,state,provider_updated_at)
  VALUES(p_operation,p_payment,observed,p_updated)
  ON CONFLICT(operation,payment) DO UPDATE
  SET state=excluded.state,provider_updated_at=excluded.provider_updated_at,observed_at=now();

  IF observed='approved' THEN
    PERFORM public.record_approved_due_payment_batch(b.id,p_payment,p_confirmed);
    IF EXISTS(SELECT 1 FROM public.due_provider_receipts r WHERE r.junta_id=b.junta_id
      AND r.provider_payment_id=p_payment AND r.batch_id=b.id AND r.state='unapplied') THEN
      UPDATE juntapp_private.guest_provider_observations SET state='unapplied'
      WHERE operation=p_operation AND payment=p_payment;
    END IF;
  ELSIF observed='refunded' THEN
    PERFORM public.record_due_provider_receipt(b.id,NULL,p_payment,p_confirmed,true);
  END IF;

  SELECT state INTO resulting FROM juntapp_private.guest_provider_observations
  WHERE operation=p_operation AND state IN ('charged_back','partial_refund','unapplied','provider_exception')
  ORDER BY array_position(ARRAY['charged_back','partial_refund','unapplied','provider_exception'],state) LIMIT 1;
  IF resulting IS NULL THEN
    SELECT CASE WHEN status='approved' THEN 'approved'
      WHEN status='refunded' OR EXISTS(SELECT 1 FROM juntapp_private.guest_provider_observations WHERE operation=p_operation AND state='refunded')
        THEN 'refunded'
      WHEN EXISTS(SELECT 1 FROM juntapp_private.guest_provider_observations WHERE operation=p_operation AND state='pending')
        THEN 'pending' ELSE 'retry' END INTO resulting
    FROM public.due_payment_batches WHERE id=b.id;
  END IF;
  IF intent.provider_state IS DISTINCT FROM resulting THEN
    UPDATE juntapp_private.guest_due_intents SET provider_state=resulting WHERE batch_id=b.id;
    INSERT INTO public.administrative_audit_events(actor,junta_id,operation,entity_type,entity_id)
    VALUES('sistema:conciliacion-invitada',b.junta_id,'dues.guest_'||resulting,'due_payment_batches',b.id);
  END IF;
  RETURN true;
END
$$;

-- Compatibility for earlier isolated fixtures. Only the local database can use this entry point.
CREATE OR REPLACE FUNCTION public.guest_mp_record_payment(
  p_operation uuid,p_merchant bigint,p_payment text,p_status text,p_amount bigint,p_currency text,
  p_live boolean,p_confirmed timestamptz,p_refunded bigint DEFAULT 0
) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  SELECT public.guest_record_mp_observation(p_operation,(juntapp_private.guest_provider_context(p_operation)->>'junta')::uuid,
    p_merchant,p_payment,p_status,p_amount,p_currency,p_live,p_confirmed,p_refunded)
  WHERE juntapp_private.guest_test_mode()='local'
$$;

CREATE FUNCTION public.guest_close_mp_reservation(p_operation uuid,p_junta uuid,p_merchant bigint,p_preference text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE b public.due_payment_batches%ROWTYPE;
DECLARE i juntapp_private.guest_due_intents%ROWTYPE;
BEGIN
  SELECT * INTO i FROM juntapp_private.guest_due_intents WHERE public_reference=p_operation;
  IF NOT FOUND OR i.expires_at>now() OR i.merchant_id IS DISTINCT FROM p_merchant OR i.provider='simulated' THEN
    RETURN false;
  END IF;
  SELECT * INTO STRICT b FROM public.due_payment_batches WHERE id=i.batch_id;
  IF b.junta_id IS DISTINCT FROM p_junta OR
    NOT juntapp_private.guest_provider_allowed(p_junta,i.provider,p_merchant,false) THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(b.junta_id||':'||b.household_id,0));
  UPDATE public.due_payment_batches SET status='rejected',updated_at=now()
  WHERE id=b.id AND mercadopago_preference_id IS NOT DISTINCT FROM p_preference
    AND (status='preference_created' OR (status='pending' AND checkout_attempt=0))
    AND NOT EXISTS(SELECT 1 FROM juntapp_private.guest_provider_observations o WHERE o.operation=p_operation
      AND o.state IN ('pending','partial_refund','charged_back','unapplied','provider_exception'));
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.administrative_audit_events(actor,junta_id,operation,entity_type,entity_id)
  VALUES('sistema:conciliacion-invitada',p_junta,'dues.guest_reservation_closed','due_payment_batches',b.id);
  RETURN true;
END
$$;

CREATE OR REPLACE FUNCTION public.guest_mp_close_expired(p_slug text,p_receipt text,p_operation uuid,p_merchant bigint,p_preference text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  SELECT public.guest_close_mp_reservation(p_operation,
    (public.guest_mp_checkout_context(p_slug,p_receipt,p_operation)->>'junta')::uuid,p_merchant,p_preference)
$$;

CREATE TABLE juntapp_private.guest_reconciliation_jobs (
  operation uuid PRIMARY KEY REFERENCES juntapp_private.guest_due_intents(public_reference),
  due_at timestamptz NOT NULL,
  lease_id uuid,
  lease_until timestamptz,
  checked_at timestamptz,
  failures integer NOT NULL DEFAULT 0,
  outcome text,
  retired boolean NOT NULL DEFAULT false,
  CHECK ((lease_id IS NULL)=(lease_until IS NULL))
);
CREATE INDEX guest_reconciliation_due ON juntapp_private.guest_reconciliation_jobs(due_at,operation) WHERE NOT retired;
ALTER TABLE juntapp_private.guest_reconciliation_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON juntapp_private.guest_reconciliation_jobs FROM PUBLIC,anon,authenticated,service_role;

INSERT INTO juntapp_private.guest_reconciliation_jobs(operation,due_at)
SELECT public_reference,least(expires_at,now()) FROM juntapp_private.guest_due_intents WHERE provider IN ('mp_sandbox','mp_live');

CREATE FUNCTION juntapp_private.enqueue_guest_reconciliation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  INSERT INTO juntapp_private.guest_reconciliation_jobs(operation,due_at)
  VALUES(NEW.public_reference,least(NEW.expires_at,now()+interval '5 minutes'));
  RETURN NEW;
END
$$;
CREATE TRIGGER enqueue_guest_reconciliation AFTER INSERT ON juntapp_private.guest_due_intents
FOR EACH ROW WHEN (NEW.provider IN ('mp_sandbox','mp_live')) EXECUTE FUNCTION juntapp_private.enqueue_guest_reconciliation();

CREATE FUNCTION public.guest_claim_reconciliation(p_limit int DEFAULT 6)
RETURNS SETOF jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  WITH due AS (
    SELECT q.operation FROM juntapp_private.guest_reconciliation_jobs q
    WHERE NOT q.retired AND q.due_at<=now() AND (q.lease_until IS NULL OR q.lease_until<=now())
    ORDER BY q.due_at,q.operation LIMIT greatest(1,least(p_limit,12))
    FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE juntapp_private.guest_reconciliation_jobs q
    SET lease_id=gen_random_uuid(),lease_until=now()+interval '90 seconds'
    FROM due WHERE q.operation=due.operation
    RETURNING q.operation,q.lease_id
  )
  SELECT juntapp_private.guest_provider_context(c.operation) ||
    jsonb_build_object('lease',c.lease_id,'knownPayments',coalesce((
      SELECT jsonb_agg(o.payment) FROM (
        SELECT payment FROM juntapp_private.guest_provider_observations WHERE operation=c.operation
        ORDER BY observed_at DESC,payment LIMIT 10
      ) o
    ),'[]'::jsonb))
  FROM claimed c
$$;

CREATE FUNCTION public.guest_finish_reconciliation(p_operation uuid,p_lease uuid,p_outcome text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE ctx jsonb;
DECLARE job juntapp_private.guest_reconciliation_jobs%ROWTYPE;
DECLARE next_run interval;
DECLARE problem boolean;
DECLARE closed boolean;
DECLARE expires timestamptz;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('verified','waiting','credential_unavailable','provider_error',
     'provider_exception','invalid_response','timeout') THEN RETURN false; END IF;
  SELECT * INTO job FROM juntapp_private.guest_reconciliation_jobs
  WHERE operation=p_operation AND lease_id=p_lease AND lease_until>now() FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  ctx:=juntapp_private.guest_provider_context(p_operation);
  expires:=(ctx->>'expiresAt')::timestamptz;
  problem:=p_outcome NOT IN ('verified','waiting');
  closed:=ctx->>'state' IN ('rejected','refunded') AND (ctx->>'providerState' IS NULL OR ctx->>'providerState' IN ('retry','refunded'));
  next_run:=CASE WHEN problem THEN make_interval(mins=>least(1440,5*(2^least(job.failures,8))::integer))
    WHEN ctx->>'state' IN ('approved','refunded','rejected') THEN interval '1 day'
    WHEN expires<now()-interval '1 day' THEN interval '6 hours'
    ELSE interval '5 minutes' END;
  UPDATE juntapp_private.guest_reconciliation_jobs SET
    due_at=now()+next_run, checked_at=now(), lease_id=NULL,lease_until=NULL,
    failures=CASE WHEN problem THEN least(job.failures+1,1000) ELSE 0 END,
    outcome=p_outcome,
    retired=(NOT problem AND closed AND ((ctx->>'attempt')::int=0 OR expires<now()-interval '85 days'))
  WHERE operation=p_operation;
  IF job.outcome IS DISTINCT FROM p_outcome AND (problem OR job.failures>0) THEN
    INSERT INTO public.administrative_audit_events(actor,junta_id,operation,entity_type,entity_id)
    VALUES('sistema:conciliacion-invitada',(ctx->>'junta')::uuid,'dues.guest_reconciliation_'||p_outcome,'due_payment_batches',ctx->>'id');
  END IF;
  RETURN true;
END
$$;

CREATE FUNCTION public.guest_reconciliation_issues(p_junta uuid)
RETURNS TABLE(operation uuid,state text,outcome text,checked_at timestamptz,next_attempt_at timestamptz,amount numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT i.public_reference,i.provider_state,q.outcome,q.checked_at,q.due_at,b.total_amount
  FROM public.due_payment_batches b JOIN juntapp_private.guest_due_intents i ON b.id=i.batch_id
  JOIN juntapp_private.guest_reconciliation_jobs q ON q.operation=i.public_reference
  WHERE b.junta_id=p_junta AND public.junta_can(p_junta,'finance.read')
    AND (i.provider_state IN ('partial_refund','charged_back','unapplied','provider_exception') OR q.failures>0)
  ORDER BY q.checked_at DESC NULLS LAST,i.public_reference LIMIT 100
$$;

CREATE FUNCTION public.guest_settlement_is_guest(p_junta uuid,p_payment text,p_reference text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS(SELECT 1 FROM juntapp_private.guest_due_intents i JOIN public.due_payment_batches b ON b.id=i.batch_id
    WHERE b.junta_id=p_junta AND i.provider='mp_live' AND (
      'juntapp-guest-'||i.public_reference=p_reference OR b.mercadopago_payment_id=p_payment OR
      EXISTS(SELECT 1 FROM juntapp_private.guest_provider_observations o WHERE o.operation=i.public_reference AND o.payment=p_payment)))
$$;

ALTER FUNCTION public.pilot_treasury_receipt(uuid,uuid) SET SCHEMA juntapp_private;
REVOKE ALL ON FUNCTION juntapp_private.pilot_treasury_receipt(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.pilot_treasury_receipt(p_junta uuid,p_due uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT juntapp_private.pilot_treasury_receipt(p_junta,p_due) || jsonb_build_object('guest_review',EXISTS(
    SELECT 1 FROM public.member_dues d JOIN juntapp_private.guest_due_intents i ON i.batch_id=d.payment_batch_id
    WHERE d.junta_id=p_junta AND d.id=p_due AND i.provider_state IN ('partial_refund','charged_back','unapplied','provider_exception')))
$$;
REVOKE ALL ON FUNCTION public.pilot_treasury_receipt(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pilot_treasury_receipt(uuid,uuid) TO authenticated;

CREATE TABLE juntapp_private.guest_receipt_downloads (
  operation uuid PRIMARY KEY REFERENCES juntapp_private.guest_due_intents(public_reference),
  token_digest text NOT NULL UNIQUE CHECK (token_digest ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz NOT NULL
);
ALTER TABLE juntapp_private.guest_receipt_downloads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON juntapp_private.guest_receipt_downloads FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.guest_create_receipt_download(p_slug text,p_receipt text,p_operation uuid,p_token text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE payload jsonb;
BEGIN
  IF p_operation IS NULL OR p_token IS NULL OR p_token !~ '^[a-f0-9]{64}$' THEN RETURN false; END IF;
  payload:=public.guest_checkout_status(p_slug,p_receipt,p_operation);
  IF payload->>'state' IS DISTINCT FROM 'approved' OR payload->>'receipt' IS NULL THEN RETURN false; END IF;
  INSERT INTO juntapp_private.guest_receipt_downloads(operation,token_digest,expires_at)
  VALUES(p_operation,p_token,now()+interval '90 days') ON CONFLICT(operation) DO UPDATE
  SET token_digest=excluded.token_digest,expires_at=excluded.expires_at;
  RETURN true;
END
$$;

CREATE FUNCTION public.guest_read_receipt_download(p_slug text,p_token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE selected record;
DECLARE payload jsonb;
BEGIN
  SELECT i.*,b.junta_id INTO selected
  FROM juntapp_private.guest_receipt_downloads d JOIN juntapp_private.guest_due_intents i ON i.public_reference=d.operation
  JOIN public.due_payment_batches b ON b.id=i.batch_id JOIN public.juntas j ON j.id=b.junta_id
  WHERE d.token_digest=p_token AND d.expires_at>now() AND j.slug=p_slug;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF selected.provider='simulated' THEN
    -- The simulated store is isolated. Its original financial result never performs a write for a read.
    SELECT jsonb_build_object('operation',selected.public_reference,'state','approved','provider','simulated',
      'receipt',jsonb_build_object('reference',b.mercadopago_payment_id,'confirmedAt',b.confirmed_at,
        'periods',selected.period_key,'amount',b.total_amount))
    INTO payload FROM public.due_payment_batches b
    WHERE b.id=selected.batch_id AND b.status='approved'
      AND juntapp_private.guest_provider_allowed(selected.junta_id,'simulated',NULL,false);
  ELSE
    payload:=juntapp_private.guest_provider_payload(selected.public_reference);
  END IF;
  IF payload->>'state' IS DISTINCT FROM 'approved' OR payload->>'receipt' IS NULL THEN RETURN NULL; END IF;
  RETURN payload;
END
$$;

REVOKE ALL ON FUNCTION juntapp_private.guest_test_mode(),
  juntapp_private.guest_provider_allowed(uuid,text,bigint,boolean),juntapp_private.guest_due_result(text,text,uuid,text),
  juntapp_private.guest_provider_context(uuid),juntapp_private.guest_provider_payload(uuid),juntapp_private.enqueue_guest_reconciliation()
  FROM PUBLIC,anon,authenticated,service_role;

REVOKE ALL ON FUNCTION public.guest_payment_portal(text,text,bigint,boolean),
  public.guest_record_mp_observation(uuid,uuid,bigint,text,text,bigint,text,boolean,timestamptz,bigint,timestamptz),
  public.guest_close_mp_reservation(uuid,uuid,bigint,text),public.guest_claim_reconciliation(int),
  public.guest_finish_reconciliation(uuid,uuid,text),public.guest_reconciliation_issues(uuid),public.guest_settlement_is_guest(uuid,text,text),
  public.guest_create_receipt_download(text,text,uuid,text),public.guest_read_receipt_download(text,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.guest_payment_portal(text,text,bigint,boolean),
  public.guest_record_mp_observation(uuid,uuid,bigint,text,text,bigint,text,boolean,timestamptz,bigint,timestamptz),
  public.guest_close_mp_reservation(uuid,uuid,bigint,text),public.guest_claim_reconciliation(int),
  public.guest_finish_reconciliation(uuid,uuid,text),public.guest_settlement_is_guest(uuid,text,text),public.guest_create_receipt_download(text,text,uuid,text),
  public.guest_read_receipt_download(text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.guest_reconciliation_issues(uuid) TO authenticated;
