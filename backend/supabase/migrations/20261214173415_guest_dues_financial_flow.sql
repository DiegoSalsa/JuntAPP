-- Sandbox enrollment is deliberately private and starts empty.
CREATE TABLE juntapp_private.guest_sandbox_juntas (
  junta_id uuid PRIMARY KEY REFERENCES public.juntas(id)
);
CREATE TABLE juntapp_private.guest_due_intents (
  batch_id uuid PRIMARY KEY REFERENCES public.due_payment_batches(id),
  public_reference uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  session_digest text NOT NULL CHECK (session_digest ~ '^[a-f0-9]{64}$'),
  period_key date[] NOT NULL,
  channel text NOT NULL CHECK (channel IN ('address','qr')),
  expires_at timestamptz NOT NULL,
  UNIQUE (session_digest,period_key)
);
CREATE INDEX guest_due_intents_expiry ON juntapp_private.guest_due_intents(expires_at);
ALTER TABLE juntapp_private.guest_sandbox_juntas ENABLE ROW LEVEL SECURITY;
ALTER TABLE juntapp_private.guest_due_intents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON juntapp_private.guest_sandbox_juntas,juntapp_private.guest_due_intents FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.search_pay_addresses(p_slug text,p_query text)
RETURNS TABLE(address text) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE term text;
BEGIN
  IF length(trim(coalesce(p_query,''))) NOT BETWEEN 5 AND 120 THEN RETURN; END IF;
  BEGIN
    term:=public.normalize_member_address(p_query);
  EXCEPTION WHEN raise_exception THEN
    RETURN;
  END;
  IF term !~ '[[:alpha:]]{2}' OR term !~ '(^| )[0-9]+[a-z]?( |$)' THEN RETURN; END IF;
  RETURN QUERY
  SELECT h.address FROM public.households h
    JOIN public.juntas j ON j.id=h.junta_id
    JOIN public.website_pages w ON w.junta_id=j.id
  WHERE j.slug=p_slug AND w.published AND public.portal_entitled(j.id)
    AND NOT EXISTS (
      SELECT 1 FROM unnest(string_to_array(term,' ')) token
      WHERE CASE WHEN token ~ '^[0-9]' THEN NOT token=ANY(string_to_array(h.normalized_address,' '))
        ELSE NOT EXISTS (SELECT 1 FROM unnest(string_to_array(h.normalized_address,' ')) word WHERE starts_with(word,token))
      END
    )
  ORDER BY (h.normalized_address=term) DESC,h.normalized_address,h.id
  LIMIT 5;
END
$$;

CREATE FUNCTION juntapp_private.pay_session_target(p_slug text,p_session text)
RETURNS TABLE(junta_id uuid,household_id uuid,address text,channel text,mode text,created_on date)
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT h.junta_id,h.id,h.address,CASE WHEN s.pass_id IS NULL THEN 'address' ELSE 'qr' END,
    coalesce(p.mode,'pending'),date_trunc('month',h.created_at AT TIME ZONE 'America/Santiago')::date
  FROM juntapp_private.pay_sessions s LEFT JOIN juntapp_private.pay_passes p ON p.id=s.pass_id
  JOIN public.households h ON (h.junta_id,h.id)=(coalesce(p.junta_id,s.junta_id),coalesce(p.household_id,s.household_id))
  JOIN public.juntas j ON j.id=h.junta_id JOIN public.website_pages w ON w.junta_id=j.id
  WHERE s.digest=p_session AND s.expires_at>now()
    AND (s.pass_id IS NULL OR (p.id IS NOT NULL AND p.revoked_at IS NULL AND (p.expires_at IS NULL OR p.expires_at>now())))
    AND j.slug=p_slug AND w.published AND public.portal_entitled(j.id)
$$;

CREATE OR REPLACE FUNCTION public.pay_pass_quote(p_slug text,p_session text,p_periods date[] DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE target record;
DECLARE current_month date:=date_trunc('month',now() AT TIME ZONE 'America/Santiago')::date;
DECLARE first_month date;
DECLARE last_month date;
DECLARE amount_due bigint;
BEGIN
  SELECT * INTO target FROM juntapp_private.pay_session_target(p_slug,p_session);
  IF NOT FOUND THEN RETURN NULL; END IF;
  first_month:=CASE WHEN target.mode='current' THEN current_month ELSE (current_month-interval '11 months')::date END;
  last_month:=CASE WHEN target.mode='current' THEN current_month ELSE (current_month+interval '12 months')::date END;

  IF p_periods IS NULL THEN
    RETURN jsonb_build_object('address',target.address,'mode',target.mode,'currentPeriod',current_month,
      'firstPeriod',first_month,'lastPeriod',last_month);
  END IF;
  IF coalesce(cardinality(p_periods),0) NOT BETWEEN 1 AND 12 OR EXISTS (
    SELECT 1 FROM unnest(p_periods) p WHERE p IS NULL OR p NOT BETWEEN first_month AND last_month OR extract(day FROM p)<>1
  ) OR (SELECT count(DISTINCT p) FROM unnest(p_periods) p)<>cardinality(p_periods) THEN
    RAISE EXCEPTION 'Selección de períodos inválida' USING ERRCODE='22023';
  END IF;
  SELECT sum(coalesce(d.amount,public.due_amount_for_period(target.junta_id,p.period)))
    INTO amount_due
  FROM unnest(p_periods) p(period)
  LEFT JOIN public.member_dues d ON d.household_id=target.household_id AND d.junta_id=target.junta_id AND d.period=p.period;
  IF amount_due IS NULL OR amount_due <= 0 THEN
    RAISE EXCEPTION 'Selección de períodos inválida' USING ERRCODE='22023';
  END IF;
  RETURN jsonb_build_object('amount',amount_due);
END
$$;

CREATE FUNCTION juntapp_private.expire_guest_due_reservations(p_junta uuid,p_household uuid)
RETURNS void LANGUAGE sql SET search_path='' AS $$
  UPDATE public.due_payment_batches b SET status='rejected',updated_at=now()
  FROM juntapp_private.guest_due_intents i WHERE b.id=i.batch_id AND b.junta_id=p_junta
    AND b.household_id=p_household AND b.status='pending' AND i.expires_at<=now()
$$;
REVOKE ALL ON FUNCTION juntapp_private.expire_guest_due_reservations(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.guest_due_checkout(p_slug text,p_session text,p_periods date[],p_expected bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE target record;
DECLARE periods date[];
DECLARE previous public.due_payment_batches%ROWTYPE;
DECLARE batch uuid;
DECLARE reference uuid;
DECLARE total bigint;
DECLARE expires timestamptz;
DECLARE permitted boolean;
BEGIN
  SELECT * INTO target FROM juntapp_private.pay_session_target(p_slug,p_session);
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM juntapp_private.guest_sandbox_juntas j WHERE j.junta_id=target.junta_id)
    OR NOT EXISTS (SELECT 1 FROM public.juntas j WHERE j.id=target.junta_id AND j.subscription_plan='juntapp_web') THEN RETURN NULL; END IF;
  PERFORM public.pay_pass_quote(p_slug,p_session,p_periods);
  IF p_expected IS NULL OR p_expected<=0 THEN RAISE EXCEPTION 'Confirma el monto de la operación' USING ERRCODE='22023'; END IF;
  SELECT array_agg(p ORDER BY p) INTO periods FROM unnest(p_periods) p;
  PERFORM pg_advisory_xact_lock(hashtextextended('dues-rate:'||target.junta_id,0));
  PERFORM pg_advisory_xact_lock(hashtextextended(target.junta_id||':'||target.household_id,0));

  SELECT b.* INTO previous FROM juntapp_private.guest_due_intents i
    JOIN public.due_payment_batches b ON b.id=i.batch_id
  WHERE i.session_digest=p_session AND i.period_key=periods;
  IF FOUND THEN
    SELECT public_reference INTO reference FROM juntapp_private.guest_due_intents WHERE batch_id=previous.id;
    IF previous.total_amount<>p_expected THEN
      RAISE EXCEPTION 'El monto cambió. Vuelve a cotizar' USING ERRCODE='22023';
    END IF;
    RETURN jsonb_build_object('operation',reference,'amount',previous.total_amount,'state',previous.status);
  END IF;

  SELECT allowed INTO permitted FROM public.consume_rate_limit(
    'guest-household:'||target.household_id,8,60);
  IF NOT coalesce(permitted,false) THEN
    RAISE EXCEPTION 'Vuelve a intentar en un momento' USING ERRCODE='22023';
  END IF;

  PERFORM juntapp_private.expire_guest_due_reservations(target.junta_id,target.household_id);
  BEGIN
    batch:=public.create_due_payment_batch_internal(target.junta_id,target.household_id,periods,
      'guest:'||md5(p_session||':'||array_to_string(periods,',')),NULL);
  EXCEPTION WHEN raise_exception THEN
    RAISE EXCEPTION 'No podemos cobrar esa selección. Prueba otro período' USING ERRCODE='22023';
  END;
  SELECT total_amount INTO total FROM public.due_payment_batches WHERE id=batch;
  IF total<>p_expected THEN
    RAISE EXCEPTION 'El monto cambió. Vuelve a cotizar' USING ERRCODE='22023';
  END IF;
  SELECT least(expires_at,now()+interval '10 minutes') INTO expires FROM juntapp_private.pay_sessions WHERE digest=p_session;
  INSERT INTO juntapp_private.guest_due_intents(batch_id,session_digest,period_key,channel,expires_at)
  VALUES(batch,p_session,periods,target.channel,expires) RETURNING public_reference INTO reference;
  RETURN jsonb_build_object('operation',reference,'amount',total,'state','pending');
END
$$;

CREATE FUNCTION public.guest_due_result(p_slug text,p_session text,p_operation uuid,p_decision text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE batch public.due_payment_batches%ROWTYPE;
DECLARE intent juntapp_private.guest_due_intents%ROWTYPE;
DECLARE ref text:='sandbox-juntapp-'||p_operation::text;
BEGIN
  SELECT b.* INTO batch FROM public.due_payment_batches b
    JOIN juntapp_private.guest_due_intents i ON i.batch_id=b.id
    JOIN juntapp_private.guest_sandbox_juntas sandbox ON sandbox.junta_id=b.junta_id
    JOIN public.juntas j ON j.id=b.junta_id
    WHERE i.public_reference=p_operation AND i.session_digest=p_session AND j.slug=p_slug
    AND i.expires_at+interval '24 hours'>now();
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(batch.junta_id||':'||batch.household_id,0));
  SELECT * INTO intent FROM juntapp_private.guest_due_intents WHERE batch_id=batch.id;
  SELECT * INTO batch FROM public.due_payment_batches WHERE id=batch.id FOR UPDATE;

  IF p_decision IS NOT NULL AND p_decision NOT IN ('approved','late_approved','rejected','refunded') THEN
    RAISE EXCEPTION 'Resultado de prueba inválido' USING ERRCODE='22023';
  END IF;
  IF batch.status='pending' AND (intent.expires_at<=now() OR p_decision='rejected') THEN
    UPDATE public.due_payment_batches SET status='rejected',updated_at=now() WHERE id=batch.id RETURNING * INTO batch;
  END IF;
  IF (p_decision='approved' AND batch.status='pending')
    OR (p_decision='late_approved' AND batch.status IN ('pending','rejected')) THEN
    -- The local provider supplies its own operation id and outcome. A late
    -- approval still goes through the receipt engine and can be unapplied.
    PERFORM public.record_approved_due_payment_batch(batch.id,ref,now());
    SELECT * INTO batch FROM public.due_payment_batches WHERE id=batch.id;
  ELSIF p_decision='refunded' AND EXISTS (SELECT 1 FROM public.due_provider_receipts r
      WHERE r.junta_id=batch.junta_id AND r.provider_payment_id=ref AND r.batch_id=batch.id) THEN
    PERFORM public.record_refunded_due_payment_batch(batch.id,ref);
    SELECT * INTO batch FROM public.due_payment_batches WHERE id=batch.id;
  END IF;
  RETURN jsonb_build_object('operation',intent.public_reference,'amount',batch.total_amount,'state',CASE
    WHEN EXISTS(SELECT 1 FROM public.due_provider_receipts r WHERE r.junta_id=batch.junta_id AND r.provider_payment_id=ref AND r.state='refunded')
      THEN 'refunded'
    WHEN EXISTS(SELECT 1 FROM public.due_provider_receipts r WHERE r.junta_id=batch.junta_id AND r.provider_payment_id=ref AND r.state='unapplied')
      THEN 'unapplied' ELSE batch.status END,
    'receipt',CASE WHEN batch.status='approved' THEN jsonb_build_object('reference',ref,'confirmedAt',batch.confirmed_at,
      'periods',intent.period_key,'amount',batch.total_amount) END);
END
$$;

REVOKE ALL ON FUNCTION public.guest_due_checkout(text,text,date[],bigint), public.guest_due_result(text,text,uuid,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.guest_due_checkout(text,text,date[],bigint), public.guest_due_result(text,text,uuid,text)
  TO service_role;

CREATE OR REPLACE FUNCTION public.pilot_treasury_grid(
  p_junta uuid,p_from date,p_months integer,p_query text DEFAULT '',p_street text DEFAULT '',
  p_state text DEFAULT 'all',p_offset integer DEFAULT 0,p_limit integer DEFAULT 20
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE output jsonb;
DECLARE first_current date:=date_trunc('month',public.current_chile_date())::date;
BEGIN
  IF NOT public.junta_can(p_junta,'finance.read') THEN RAISE EXCEPTION 'Acceso no autorizado' USING ERRCODE='42501'; END IF;
  IF p_from IS NULL OR extract(day FROM p_from)<>1 OR p_from NOT BETWEEN '2000-01-01' AND '2099-12-01'
     OR p_months IS NULL OR p_months NOT BETWEEN 1 AND 24
     OR p_state IS NULL OR p_state NOT IN ('all','paid','overdue','current','future','processing','refunded') THEN
    RAISE EXCEPTION 'Período o estado inválido' USING ERRCODE='22023';
  END IF;
  WITH homes AS MATERIALIZED (
    SELECT h.id,h.address,h.created_at,
       regexp_replace(coalesce(h.address_line,h.address),'[[:space:]]+[0-9]+[a-zA-Z]?$','') AS street,
       (SELECT count(*) FROM public.directory_residences r
         WHERE r.junta_id=p_junta AND r.household_id=h.id AND r.ended_at IS NULL) AS residents
    FROM public.households h WHERE h.junta_id=p_junta
  ), periods AS MATERIALIZED (
    SELECT series.period::date AS period,public.due_amount_for_period(p_junta,series.period::date) AS tariff
    FROM generate_series(p_from::timestamp,p_from::timestamp+(p_months-1)*interval '1 month',interval '1 month') series(period)
  ), cells AS MATERIALIZED (
    SELECT h.id,h.address,h.street,h.residents,p.period,coalesce(d.amount,p.tariff) AS amount,
      CASE WHEN d.status='paid' THEN 'paid'
        WHEN b.status='pending' AND intent.expires_at<=now() THEN
          CASE WHEN p.period<first_current THEN 'overdue' WHEN p.period=first_current THEN 'current' ELSE 'future' END
        WHEN d.status='preference_created' OR b.status IN ('pending','preference_created') THEN 'processing'
        WHEN d.status='refunded' OR b.status='reversed' THEN 'refunded'
        WHEN d.id IS NULL AND p.period<date_trunc('month',h.created_at AT TIME ZONE 'America/Santiago')::date THEN 'unrecorded'
        WHEN p.period<first_current THEN 'overdue'
        WHEN p.period=first_current THEN 'current' ELSE 'future' END AS state,
      CASE WHEN intent.batch_id IS NOT NULL AND d.payment_source='mercadopago' THEN 'sandbox' ELSE d.payment_source END AS source,
      CASE WHEN d.status='paid' AND d.payment_source IN ('manual','mercadopago') AND t.id IS NOT NULL THEN d.id END AS receipt
    FROM homes h CROSS JOIN periods p
    LEFT JOIN public.member_dues d ON (d.junta_id,d.household_id,d.period)=(p_junta,h.id,p.period)
    LEFT JOIN public.due_payment_batches b ON b.id=d.payment_batch_id AND b.junta_id=p_junta
    LEFT JOIN juntapp_private.guest_due_intents intent ON intent.batch_id=b.id
    LEFT JOIN public.transactions t ON t.id=coalesce(b.transaction_id,d.transaction_id) AND t.junta_id=p_junta AND t.type='ingreso'
    WHERE strpos(lower(h.address),lower(left(trim(coalesce(p_query,'')),150)))>0
      AND (nullif(trim(p_street),'') IS NULL OR lower(h.street)=lower(trim(p_street)))
  ), matching AS MATERIALIZED (
    SELECT c.id,c.address,c.street,c.residents
    FROM cells c GROUP BY c.id,c.address,c.street,c.residents
    HAVING p_state='all' OR bool_or(c.state=p_state)
  ), paged AS (
    SELECT * FROM matching ORDER BY lower(address),id
      OFFSET greatest(0,coalesce(p_offset,0)) LIMIT greatest(1,least(100,coalesce(p_limit,20)))
  ), report AS (
    SELECT
      count(*) FILTER (WHERE c.state='paid') AS paid_count,
      coalesce(sum(c.amount) FILTER (WHERE c.state='paid'),0) AS paid_amount,
      coalesce(sum(c.amount) FILTER (WHERE c.state='paid' AND c.source='historical'),0) AS historical_amount,
      coalesce(sum(c.amount) FILTER (WHERE c.receipt IS NOT NULL),0) AS accredited_amount,
      coalesce(sum(c.amount) FILTER (WHERE c.state='overdue'),0) AS overdue_amount,
      coalesce(sum(c.amount) FILTER (WHERE c.state='current'),0) AS current_amount,
      coalesce(sum(c.amount) FILTER (WHERE c.state='future'),0) AS future_amount,
      coalesce(sum(c.amount) FILTER (WHERE c.state='processing'),0) AS processing_amount
    FROM cells c JOIN matching m ON m.id=c.id
  ), entries AS (
    SELECT h.*,(SELECT jsonb_agg(jsonb_build_object('period',c.period,'state',c.state,'amount',c.amount,
      'source',c.source,'receipt',c.receipt) ORDER BY c.period) FROM cells c WHERE c.id=h.id) AS cells
    FROM paged h
  )
  SELECT jsonb_build_object(
    'rows',coalesce((SELECT jsonb_agg(to_jsonb(e) ORDER BY lower(e.address),e.id) FROM entries e),'[]'::jsonb),
    'periods',(SELECT jsonb_agg(p.period ORDER BY p.period) FROM periods p),
    'streets',coalesce((SELECT jsonb_agg(street ORDER BY street) FROM (SELECT DISTINCT street FROM homes) s),'[]'::jsonb),
    'summary',(SELECT to_jsonb(report) FROM report),'total',(SELECT count(*) FROM matching),'current',first_current
  ) INTO output;
  RETURN output;
END
$$;

CREATE OR REPLACE FUNCTION public.create_due_payment_batch(
  p_junta_id uuid, p_household_id uuid, p_periods date[], p_request_key text, p_created_by uuid DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_request_key = 'manual:' || md5(p_household_id || ':' || array_to_string(p_periods,',')) THEN
    PERFORM public.assert_due_manual_actor(p_junta_id, p_created_by);
  ELSIF p_created_by IS NULL OR juntapp_private.audit_actor() IS DISTINCT FROM p_created_by::text
    OR NOT EXISTS (SELECT 1 FROM public.profiles
      WHERE id=p_created_by AND junta_id=p_junta_id AND membership_status='active'
        AND juntapp_private.account_enabled(p_created_by)) THEN
    RAISE EXCEPTION 'El cobro requiere un socio activo de la junta' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.juntas j WHERE j.id=p_junta_id
    AND j.subscription_plan IN ('juntapp','juntapp_web') AND j.subscription_status='authorized'
    AND (j.billing_mode<>'trial_then_subscription' OR j.trial_ends_at>now())) THEN
    RAISE EXCEPTION 'La suscripción vigente debe incluir la gestión de cuotas' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('dues-rate:'||p_junta_id,0));
  PERFORM pg_advisory_xact_lock(hashtextextended(p_junta_id||':'||p_household_id,0));
  PERFORM juntapp_private.expire_guest_due_reservations(p_junta_id,p_household_id);
  RETURN public.create_due_payment_batch_internal(p_junta_id,p_household_id,p_periods,p_request_key,p_created_by);
END
$$;
