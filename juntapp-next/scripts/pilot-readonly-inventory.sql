\set ON_ERROR_STOP on
\if :{?junta}
\else
  \echo Ejecuta con -v junta=UUID_DE_LA_JUNTA
  \quit
\endif

BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;

SELECT jsonb_build_object(
  'scope',j.id,
  'captured_at',transaction_timestamp(),
  'profiles',(SELECT count(*) FROM public.profiles p WHERE p.junta_id=j.id),
  'households',(SELECT count(*) FROM public.households h WHERE h.junta_id=j.id),
  'unlinked_income',(SELECT count(*) FROM public.transactions t
    WHERE t.junta_id=j.id AND t.type='ingreso'
      AND NOT EXISTS(SELECT 1 FROM public.member_dues d WHERE d.junta_id=j.id AND d.transaction_id=t.id)
      AND NOT EXISTS(SELECT 1 FROM public.due_payment_batches b WHERE b.junta_id=j.id AND b.transaction_id=t.id)
      AND NOT EXISTS(SELECT 1 FROM public.due_provider_receipts r WHERE r.junta_id=j.id AND r.transaction_id=t.id))
) AS inventory
FROM public.juntas j WHERE j.id=:'junta'::uuid;

SELECT to_regclass('public.directory_memberships') IS NOT NULL AS has_directory \gset
\if :has_directory
SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.source,m.archived),'[]') AS memberships_by_origin
FROM (SELECT source,ended_at IS NOT NULL AS archived,count(*)
      FROM public.directory_memberships WHERE junta_id=:'junta'::uuid GROUP BY 1,2) m;
\endif

SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.period,d.status,d.origin),'[]') AS dues_by_period
FROM (SELECT period,status,coalesce(payment_source,'sin origen') AS origin,count(*),sum(amount) AS amount
      FROM public.member_dues WHERE junta_id=:'junta'::uuid GROUP BY 1,2,3) d;

SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY b.status,b.origin),'[]') AS checkout_batches
FROM (SELECT status,coalesce(payment_source,'sin origen') AS origin,count(*),sum(total_amount) AS amount
      FROM public.due_payment_batches WHERE junta_id=:'junta'::uuid GROUP BY 1,2) b;

SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.state),'[]') AS provider_receipts
FROM (SELECT state,count(*),sum(amount) AS amount FROM public.due_provider_receipts
      WHERE junta_id=:'junta'::uuid GROUP BY 1) r;

SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.type,t.source),'[]') AS ledger
FROM (SELECT type,source,count(*),sum(amount) AS gross_recorded,sum(net_amount) AS net_recorded
      FROM public.transactions WHERE junta_id=:'junta'::uuid GROUP BY 1,2) t;

SELECT coalesce(jsonb_agg(to_jsonb(o) ORDER BY o.bucket_id),'[]') AS storage_by_tenant_prefix
FROM (SELECT bucket_id,count(*) FROM storage.objects WHERE split_part(name,'/',1)=:'junta' GROUP BY 1) o;

ROLLBACK;
