CREATE FUNCTION public.pilot_treasury_grid(
  p_junta uuid,p_from date,p_months integer,p_query text DEFAULT '',p_street text DEFAULT '',
  p_state text DEFAULT 'all',p_offset integer DEFAULT 0,p_limit integer DEFAULT 20
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE output jsonb;
DECLARE first_current date:=date_trunc('month',public.current_chile_date())::date;
BEGIN
  IF NOT public.junta_can(p_junta,'finance.read') THEN RAISE EXCEPTION 'Acceso no autorizado' USING ERRCODE='42501'; END IF;
  IF p_from IS NULL OR extract(day FROM p_from)<>1 OR p_from NOT BETWEEN '2000-01-01' AND '2099-12-01'
     OR p_months IS NULL OR p_months NOT BETWEEN 1 AND 24
     OR p_state IS NULL OR p_state NOT IN ('all','paid','overdue','current','future','processing') THEN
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
        WHEN d.status='preference_created' OR b.status IN ('pending','preference_created') THEN 'processing'
        WHEN d.id IS NULL AND p.period<date_trunc('month',h.created_at AT TIME ZONE 'America/Santiago')::date THEN 'unrecorded'
        WHEN p.period<first_current THEN 'overdue'
        WHEN p.period=first_current THEN 'current' ELSE 'future' END AS state,
      d.payment_source AS source,
      CASE WHEN d.status='paid' AND d.payment_source IN ('manual','mercadopago') AND t.id IS NOT NULL THEN d.id END AS receipt
    FROM homes h CROSS JOIN periods p
    LEFT JOIN public.member_dues d ON (d.junta_id,d.household_id,d.period)=(p_junta,h.id,p.period)
    LEFT JOIN public.due_payment_batches b ON b.id=d.payment_batch_id AND b.junta_id=p_junta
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

CREATE FUNCTION public.pilot_treasury_receipt(p_junta uuid,p_due uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object('junta',j.name,'address',h.address,'amount',coalesce(b.total_amount,d.amount),
    'transaction_id',t.id,'paid_at',coalesce(b.confirmed_at,d.paid_at),'source',d.payment_source,
    'method',coalesce(b.manual_payment_method,d.manual_payment_method),
    'provider_reference',coalesce(b.mercadopago_payment_id,d.mercadopago_payment_id),
    'periods',CASE WHEN b.id IS NULL THEN jsonb_build_array(jsonb_build_object('period',d.period,'amount',d.amount))
      ELSE (SELECT jsonb_agg(jsonb_build_object('period',i.period,'amount',i.amount) ORDER BY i.period)
        FROM public.due_payment_batch_items i WHERE i.batch_id=b.id) END)
  FROM public.member_dues d
  JOIN public.juntas j ON j.id=d.junta_id
  JOIN public.households h ON (h.junta_id,h.id)=(d.junta_id,d.household_id)
  LEFT JOIN public.due_payment_batches b ON b.id=d.payment_batch_id AND b.junta_id=d.junta_id AND b.status='approved'
  JOIN public.transactions t ON t.id=coalesce(b.transaction_id,d.transaction_id) AND t.junta_id=d.junta_id AND t.type='ingreso'
  WHERE public.junta_can(p_junta,'finance.read') AND d.junta_id=p_junta AND d.id=p_due
    AND d.status='paid' AND d.payment_source IN ('manual','mercadopago')
    AND coalesce(b.confirmed_at,d.paid_at) IS NOT NULL
$$;

CREATE FUNCTION public.pilot_issue_qr_batch(p_junta uuid,p_mode text,p_entries jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE item record;
BEGIN
  IF NOT public.junta_can(p_junta,'qr.manage') THEN RAISE EXCEPTION 'Acceso no autorizado' USING ERRCODE='42501'; END IF;
  IF p_mode IS NULL OR p_mode NOT IN ('current','pending') OR jsonb_typeof(p_entries) IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_entries) NOT BETWEEN 1 AND 25
    OR (SELECT count(DISTINCT e->>'household') FROM jsonb_array_elements(p_entries) e)<>jsonb_array_length(p_entries) THEN
    RAISE EXCEPTION 'Selecciona de 1 a 25 domicilios distintos' USING ERRCODE='22023';
  END IF;
  FOR item IN SELECT (e->>'household')::uuid AS household,e->>'digest' AS digest
    FROM jsonb_array_elements(p_entries) e ORDER BY 1
  LOOP
    PERFORM public.manage_pay_pass(p_junta,item.household,'issue',p_mode,item.digest,false,NULL);
  END LOOP;
  RETURN jsonb_array_length(p_entries);
END
$$;

REVOKE EXECUTE ON FUNCTION public.pilot_treasury_grid(uuid,date,integer,text,text,text,integer,integer),
  public.pilot_treasury_receipt(uuid,uuid),public.pilot_issue_qr_batch(uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pilot_treasury_grid(uuid,date,integer,text,text,text,integer,integer),
  public.pilot_treasury_receipt(uuid,uuid),public.pilot_issue_qr_batch(uuid,text,jsonb) TO authenticated;
