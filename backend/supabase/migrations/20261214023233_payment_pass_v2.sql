CREATE TABLE juntapp_private.pay_passes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  junta_id uuid NOT NULL,
  household_id uuid NOT NULL,
  digest text NOT NULL UNIQUE CHECK (digest ~ '^[a-f0-9]{64}$'),
  mode text NOT NULL CHECK (mode IN ('current','pending')),
  issued_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  FOREIGN KEY (junta_id,household_id) REFERENCES public.households(junta_id,id)
);
CREATE UNIQUE INDEX one_permanent_pay_pass ON juntapp_private.pay_passes(junta_id,household_id,mode)
  WHERE revoked_at IS NULL AND expires_at IS NULL;
CREATE INDEX pay_pass_lookup ON juntapp_private.pay_passes(junta_id,household_id,created_at DESC);
CREATE TABLE juntapp_private.pay_sessions (
  digest text PRIMARY KEY CHECK (digest ~ '^[a-f0-9]{64}$'),
  pass_id uuid NOT NULL REFERENCES juntapp_private.pay_passes(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX pay_sessions_expiry ON juntapp_private.pay_sessions(expires_at);
ALTER TABLE juntapp_private.pay_passes ENABLE ROW LEVEL SECURITY;
ALTER TABLE juntapp_private.pay_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON juntapp_private.pay_passes,juntapp_private.pay_sessions FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.manage_pay_pass(p_junta uuid,p_household uuid,p_operation text,p_mode text DEFAULT NULL,
  p_digest text DEFAULT NULL,p_temporary boolean DEFAULT false,p_pass uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF NOT public.junta_can(p_junta,'qr.manage') OR NOT EXISTS (
    SELECT 1 FROM public.households h WHERE (h.junta_id,h.id)=(p_junta,p_household)
  ) THEN RAISE EXCEPTION 'Acceso no autorizado' USING ERRCODE='42501'; END IF;
  IF p_operation='list' THEN
    RETURN coalesce((SELECT jsonb_agg(to_jsonb(l) ORDER BY l.created_at DESC) FROM
      (SELECT id,mode,created_at,expires_at,revoked_at FROM juntapp_private.pay_passes
       WHERE junta_id=p_junta AND household_id=p_household ORDER BY created_at DESC LIMIT 30) l),'[]'::jsonb);
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_household::text,2781));
  IF p_operation='revoke' THEN
    UPDATE juntapp_private.pay_passes SET revoked_at=now()
    WHERE id=p_pass AND junta_id=p_junta AND household_id=p_household AND revoked_at IS NULL;
    RETURN jsonb_build_object('ok',true);
  END IF;
  IF p_operation IS DISTINCT FROM 'issue' OR p_mode IS NULL OR p_mode NOT IN ('current','pending')
     OR p_digest IS NULL OR p_digest !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Credencial inválida' USING ERRCODE='22023';
  END IF;
  IF p_temporary THEN
    UPDATE juntapp_private.pay_passes SET revoked_at=now()
    WHERE junta_id=p_junta AND household_id=p_household AND mode=p_mode AND expires_at IS NOT NULL AND revoked_at IS NULL;
  ELSE
    UPDATE juntapp_private.pay_passes SET revoked_at=now()
    WHERE junta_id=p_junta AND household_id=p_household AND mode=p_mode AND expires_at IS NULL AND revoked_at IS NULL;
  END IF;
  INSERT INTO juntapp_private.pay_passes(junta_id,household_id,digest,mode,issued_by,expires_at)
  VALUES(p_junta,p_household,p_digest,p_mode,auth.uid(),CASE WHEN p_temporary THEN now()+interval '1 hour' END);
  RETURN jsonb_build_object('ok',true);
END
$$;

CREATE FUNCTION public.exchange_pay_pass(p_slug text,p_digest text,p_session text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE selected juntapp_private.pay_passes%ROWTYPE;
BEGIN
  SELECT p.* INTO selected FROM juntapp_private.pay_passes p
    JOIN public.juntas j ON j.id=p.junta_id JOIN public.website_pages w ON w.junta_id=j.id
  WHERE p.digest=p_digest AND p.revoked_at IS NULL AND (p.expires_at IS NULL OR p.expires_at>now())
    AND j.slug=p_slug AND w.published AND public.portal_entitled(j.id)
  FOR SHARE OF p;
  IF NOT FOUND OR p_session IS NULL OR p_session !~ '^[a-f0-9]{64}$' THEN RETURN false; END IF;
  WITH expired AS (SELECT digest FROM juntapp_private.pay_sessions WHERE expires_at<=now()
    ORDER BY expires_at LIMIT 40 FOR UPDATE SKIP LOCKED)
  DELETE FROM juntapp_private.pay_sessions s USING expired e WHERE s.digest=e.digest;
  INSERT INTO juntapp_private.pay_sessions(digest,pass_id,expires_at)
  VALUES (p_session,selected.id,least(now()+interval '15 minutes',coalesce(selected.expires_at,'infinity')));
  RETURN true;
END
$$;

CREATE FUNCTION public.pay_pass_quote(p_slug text,p_session text,p_periods date[] DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE selected juntapp_private.pay_passes%ROWTYPE;
DECLARE public_name text;
DECLARE available jsonb;
DECLARE amount_due bigint;
DECLARE current_month date:=date_trunc('month', now() AT TIME ZONE 'America/Santiago')::date;
BEGIN
  SELECT p.* INTO selected FROM juntapp_private.pay_sessions s JOIN juntapp_private.pay_passes p ON p.id=s.pass_id
    JOIN public.juntas j ON j.id=p.junta_id JOIN public.website_pages w ON w.junta_id=j.id
  WHERE s.digest=p_session AND s.expires_at>now() AND p.revoked_at IS NULL
    AND (p.expires_at IS NULL OR p.expires_at>now()) AND j.slug=p_slug AND w.published AND public.portal_entitled(j.id);
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT name INTO public_name FROM public.juntas WHERE id=selected.junta_id;
  WITH periods AS (
    SELECT current_month AS period
    UNION
    SELECT d.period FROM public.member_dues d WHERE selected.mode='pending' AND d.junta_id=selected.junta_id
      AND d.household_id=selected.household_id AND d.period BETWEEN (current_month-interval '11 months')::date AND current_month
  ), payable AS (
    SELECT source.period,coalesce(d.amount,public.due_amount_for_period(selected.junta_id,source.period))::int AS amount
    FROM periods source LEFT JOIN public.member_dues d ON d.junta_id=selected.junta_id
      AND d.household_id=selected.household_id AND d.period=source.period
    WHERE (d.id IS NULL OR d.status IN ('pending','rejected','refunded')) AND NOT EXISTS (
      SELECT 1 FROM public.due_payment_batches b JOIN public.due_payment_batch_items i ON i.batch_id=b.id
      WHERE b.junta_id=selected.junta_id AND b.household_id=selected.household_id
        AND i.period=source.period AND b.status IN ('pending','preference_created')
    )
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('period',period,'amount',amount) ORDER BY period),'[]'::jsonb),
    sum(amount) FILTER (WHERE period=ANY(p_periods))
  INTO available,amount_due FROM payable WHERE amount>0;
  IF p_periods IS NULL THEN
    RETURN jsonb_build_object('junta',public_name,'mode',selected.mode,'periods',available);
  END IF;
  IF cardinality(p_periods) NOT BETWEEN 1 AND 12 OR amount_due IS NULL
     OR (SELECT count(*) FROM jsonb_array_elements(available) e WHERE (e->>'period')::date=ANY(p_periods))<>cardinality(p_periods) THEN
    RAISE EXCEPTION 'Los períodos seleccionados no están disponibles' USING ERRCODE='22023';
  END IF;
  RETURN jsonb_build_object('junta',public_name,'mode',selected.mode,'amount',amount_due,'simulated',true);
END
$$;
REVOKE EXECUTE ON FUNCTION public.manage_pay_pass(uuid,uuid,text,text,text,boolean,uuid),
  public.exchange_pay_pass(text,text,text),public.pay_pass_quote(text,text,date[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.manage_pay_pass(uuid,uuid,text,text,text,boolean,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.exchange_pay_pass(text,text,text),public.pay_pass_quote(text,text,date[]) TO service_role;
