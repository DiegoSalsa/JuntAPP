-- Keep addresses out of the public checkout status response and out of scheduler logs.
CREATE FUNCTION public.guest_receipt_document(p_slug text,p_operation uuid,p_browser text,p_recovery text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  WITH authorized AS MATERIALIZED (
    SELECT CASE
      WHEN p_operation IS NOT NULL AND p_browser ~ '^[a-f0-9]{64}$' AND p_recovery IS NULL
        THEN public.guest_checkout_status(p_slug,p_browser,p_operation)
      WHEN p_operation IS NULL AND p_browser IS NULL AND p_recovery ~ '^[a-f0-9]{64}$'
        THEN public.guest_read_receipt_download(p_slug,p_recovery)
    END AS result
  )
  SELECT authorized.result || jsonb_build_object('junta',j.name,'address',h.address,'provider',i.provider)
  FROM authorized JOIN juntapp_private.guest_due_intents i ON i.public_reference=(authorized.result->>'operation')::uuid
  JOIN public.due_payment_batches b ON b.id=i.batch_id
  JOIN public.juntas j ON j.id=b.junta_id AND j.slug=p_slug
  JOIN public.households h ON h.id=b.household_id AND h.junta_id=b.junta_id
  WHERE authorized.result->>'state'='approved' AND jsonb_typeof(authorized.result->'receipt')='object'
$$;

CREATE FUNCTION public.guest_reconciliation_health()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object(
    'financialExceptions',count(*) FILTER (WHERE i.provider_state IN ('partial_refund','charged_back','unapplied','provider_exception')),
    'retrying',count(*) FILTER (WHERE q.failures>0),
    'ready',count(*) FILTER (WHERE q.due_at<=now() AND (q.lease_until IS NULL OR q.lease_until<=now())),
    'overdue',count(*) FILTER (WHERE q.due_at<now()-interval '15 minutes' AND (q.lease_until IS NULL OR q.lease_until<=now()))
  )
  FROM juntapp_private.guest_reconciliation_jobs q
  JOIN juntapp_private.guest_due_intents i ON i.public_reference=q.operation
  WHERE NOT q.retired
$$;

REVOKE ALL ON FUNCTION public.guest_receipt_document(text,uuid,text,text),public.guest_reconciliation_health()
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.guest_receipt_document(text,uuid,text,text),public.guest_reconciliation_health()
  TO service_role;
