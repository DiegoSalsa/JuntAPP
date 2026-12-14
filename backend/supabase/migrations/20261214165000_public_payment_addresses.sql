-- A checkout session can start from a public address or an existing QR.
ALTER TABLE juntapp_private.pay_sessions
  ALTER COLUMN pass_id DROP NOT NULL,
  ADD COLUMN junta_id uuid,
  ADD COLUMN household_id uuid,
  ADD CONSTRAINT pay_sessions_address_household FOREIGN KEY (junta_id,household_id)
    REFERENCES public.households(junta_id,id) MATCH FULL ON DELETE CASCADE,
  ADD CONSTRAINT pay_sessions_single_entry_point CHECK (num_nonnulls(pass_id,household_id)=1);

CREATE FUNCTION public.search_pay_addresses(p_slug text,p_query text)
RETURNS TABLE(address text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE term text;
BEGIN
  IF length(trim(coalesce(p_query,''))) NOT BETWEEN 3 AND 120 THEN RETURN; END IF;
  BEGIN
    term:=public.normalize_member_address(p_query);
  EXCEPTION WHEN raise_exception THEN
    RETURN;
  END;
  IF length(term)<3 THEN RETURN; END IF;

  RETURN QUERY
  SELECT h.address FROM public.households h
    JOIN public.juntas j ON j.id=h.junta_id
    JOIN public.website_pages w ON w.junta_id=j.id
  WHERE j.slug=p_slug AND w.published AND public.portal_entitled(j.id)
    AND NOT EXISTS (
      SELECT 1 FROM unnest(string_to_array(term,' ')) token
      WHERE strpos(h.normalized_address,token)=0
    )
  ORDER BY (h.normalized_address=term) DESC, starts_with(h.normalized_address,term) DESC,h.normalized_address,h.id
  LIMIT 8;
END
$$;

CREATE FUNCTION public.open_pay_address(p_slug text,p_address text,p_session text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE selected_junta uuid;
DECLARE selected_household uuid;
BEGIN
  IF p_session IS NULL OR p_session !~ '^[a-f0-9]{64}$' THEN RETURN false; END IF;

  SELECT h.junta_id,h.id INTO selected_junta,selected_household
    FROM public.households h JOIN public.juntas j ON j.id=h.junta_id
    JOIN public.website_pages w ON w.junta_id=j.id
  WHERE j.slug=p_slug AND h.address=p_address AND w.published AND public.portal_entitled(j.id)
  LIMIT 1;
  IF NOT FOUND THEN RETURN false; END IF;

  WITH expired AS (SELECT digest FROM juntapp_private.pay_sessions WHERE expires_at<=now()
    ORDER BY expires_at LIMIT 40 FOR UPDATE SKIP LOCKED)
  DELETE FROM juntapp_private.pay_sessions s USING expired e WHERE s.digest=e.digest;
  INSERT INTO juntapp_private.pay_sessions(digest,junta_id,household_id,expires_at)
  VALUES(p_session,selected_junta,selected_household,now()+interval '15 minutes');
  RETURN true;
END
$$;

CREATE OR REPLACE FUNCTION public.pay_pass_quote(p_slug text,p_session text,p_periods date[] DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE selected_junta uuid;
DECLARE selected_household uuid;
DECLARE selected_mode text;
DECLARE selected_address text;
DECLARE public_name text;
DECLARE available jsonb;
DECLARE amount_due bigint;
DECLARE current_month date:=date_trunc('month',now() AT TIME ZONE 'America/Santiago')::date;
BEGIN
  SELECT h.junta_id,h.id,coalesce(p.mode,'pending'),CASE WHEN s.pass_id IS NULL THEN h.address END,j.name
    INTO selected_junta,selected_household,selected_mode,selected_address,public_name
    FROM juntapp_private.pay_sessions s LEFT JOIN juntapp_private.pay_passes p ON p.id=s.pass_id
    JOIN public.households h ON (h.junta_id,h.id)=(coalesce(p.junta_id,s.junta_id),coalesce(p.household_id,s.household_id))
    JOIN public.juntas j ON j.id=h.junta_id JOIN public.website_pages w ON w.junta_id=j.id
  WHERE s.digest=p_session AND s.expires_at>now()
    AND (s.pass_id IS NULL OR (p.id IS NOT NULL AND p.revoked_at IS NULL AND (p.expires_at IS NULL OR p.expires_at>now())))
    AND j.slug=p_slug AND w.published AND public.portal_entitled(j.id);
  IF NOT FOUND THEN RETURN NULL; END IF;

  WITH periods AS (
    SELECT current_month AS period
    UNION
    SELECT d.period FROM public.member_dues d WHERE selected_mode='pending' AND d.junta_id=selected_junta
      AND d.household_id=selected_household AND d.period BETWEEN (current_month-interval '11 months')::date AND current_month
  ), payable AS (
    SELECT source.period,coalesce(d.amount,public.due_amount_for_period(selected_junta,source.period))::int AS amount
    FROM periods source LEFT JOIN public.member_dues d ON d.junta_id=selected_junta
      AND d.household_id=selected_household AND d.period=source.period
    WHERE (d.id IS NULL OR (d.status IN ('pending','rejected','refunded')
      AND (d.status<>'pending' OR (d.mercadopago_payment_id IS NULL AND d.mercadopago_preference_id IS NULL))))
    AND NOT EXISTS (
      SELECT 1 FROM public.due_payment_batches b JOIN public.due_payment_batch_items i ON i.batch_id=b.id
      WHERE b.junta_id=selected_junta AND b.household_id=selected_household
        AND i.period=source.period AND b.status IN ('pending','preference_created')
    )
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('period',period,'amount',amount) ORDER BY period),'[]'::jsonb),
    sum(amount) FILTER (WHERE period=ANY(p_periods))
  INTO available,amount_due FROM payable WHERE amount>0;
  IF p_periods IS NULL THEN
    RETURN jsonb_build_object('junta',public_name,'mode',selected_mode,'periods',available)
      || CASE WHEN selected_address IS NULL THEN '{}'::jsonb
           ELSE jsonb_build_object('address',selected_address,'currentPeriod',current_month,
             'currentPaid',EXISTS(SELECT 1 FROM public.member_dues d WHERE d.junta_id=selected_junta
               AND d.household_id=selected_household AND d.period=current_month AND d.status='paid')) END;
  END IF;
  IF cardinality(p_periods) NOT BETWEEN 1 AND 12 OR amount_due IS NULL
     OR (SELECT count(*) FROM jsonb_array_elements(available) e WHERE (e->>'period')::date=ANY(p_periods))<>cardinality(p_periods) THEN
    RAISE EXCEPTION 'Los períodos seleccionados no están disponibles' USING ERRCODE='22023';
  END IF;
  RETURN jsonb_build_object('junta',public_name,'mode',selected_mode,'amount',amount_due,'simulated',true);
END
$$;

REVOKE EXECUTE ON FUNCTION public.search_pay_addresses(text,text),public.open_pay_address(text,text,text)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.search_pay_addresses(text,text),public.open_pay_address(text,text,text)
  TO service_role;
