#!/usr/bin/env bash
set -euo pipefail
umask 077

cd -- "$(dirname -- "$0")/.."
admin_url=$(node -e '
  const url = new URL(process.env.DUE_TEST_DATABASE_URL);
  if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || url.pathname !== "/postgres" || url.search || url.hash) {
    throw new Error("Use the postgres database in a disposable loopback PostgreSQL cluster");
  }
  process.stdout.write(url.href);
')
db_prefix="phase0_${BASHPID}_$(date +%s)"
base_db="${db_prefix}_base"
upgrade_db="${db_prefix}_upgrade"
rollback_db="${db_prefix}_rollback"
tmp=$(mktemp -d)
psql_bin="${DUE_TEST_PSQL:-psql}"
created=()

cleanup() {
  for name in "${created[@]}"; do
    "$psql_bin" "$admin_url" -Xq -v ON_ERROR_STOP=1 -c "DROP DATABASE \"$name\"" || true
  done
  rm -f -- "$tmp/base.dump"; rmdir -- "$tmp"
}
trap cleanup EXIT

for name in "$base_db" "$upgrade_db" "$rollback_db"; do
  "$psql_bin" "$admin_url" -Xq -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$name\""
  created+=("$name")
done

base="${admin_url%/*}/$base_db"
upgrade="${admin_url%/*}/$upgrade_db"
rollback="${admin_url%/*}/$rollback_db"
run_sql() { "$psql_bin" "$1" -Xq -v ON_ERROR_STOP=1 "${@:2}"; }

run_sql "$base" -f scripts/test-due-payment-batches-setup.sql
pending=()
for migration in ../backend/supabase/migrations/*.sql; do
  if [[ ${migration##*/} < 20261212 ]]; then
    run_sql "$base" -1 -f "$migration"
  else
    pending+=("$migration")
  fi
done
run_sql "$base" -f scripts/test-due-payment-batches-fixtures.sql
run_sql "$base" <<'SQL'
SELECT set_config('request.jwt.claim.role', 'service_role', false);
SET ROLE service_role;
DO $$
DECLARE
  junta uuid := '11111111-1111-4111-8111-111111111111';
  home uuid := '22222222-2222-4222-8222-222222222222';
  actor uuid := '33333333-3333-4333-8333-333333333333';
  period date := date_trunc('month', public.current_chile_date())::date;
  batch uuid;
BEGIN
  PERFORM public.record_manual_due_payment_batch(junta, home, ARRAY[period], 'cash', actor);
  batch := public.create_due_payment_batch(junta, home, ARRAY[(period + interval '1 month')::date], 'synthetic-restore', actor);
  PERFORM public.claim_due_batch_checkout(batch, NULL);
  PERFORM public.complete_due_batch_checkout(batch, 1, 'synthetic-preference', 'https://example.invalid/payment', now() + interval '30 minutes');
  PERFORM public.record_approved_due_payment_batch(batch, 'synthetic-provider-payment', now());
END;
$$;
SQL
run_sql "$base" -f ../qa-evidence/contencion-emergencia-rpc-juntapp.sql
run_sql "$base" -f ../qa-evidence/probar-compatibilidad-contencion-c6dda2b.sql

snapshot() {
  run_sql "$1" -At <<'SQL'
SELECT jsonb_build_object(
  'juntas', (SELECT count(*) FROM public.juntas),
  'personas', (SELECT count(*) FROM public.profiles),
  'auth', (SELECT count(*) FROM auth.users),
  'domicilios', (SELECT count(*) FROM public.households),
  'cuotas', (SELECT jsonb_agg(item ORDER BY status) FROM (SELECT status, count(*), sum(amount) FROM public.member_dues GROUP BY status) item),
  'lotes', (SELECT jsonb_agg(item ORDER BY status) FROM (SELECT status, count(*), sum(total_amount) FROM public.due_payment_batches GROUP BY status) item),
  'recibos', (SELECT jsonb_agg(item ORDER BY state) FROM (SELECT state, count(*), sum(amount) FROM public.due_provider_receipts GROUP BY state) item),
  'caja', (SELECT jsonb_agg(item ORDER BY source, type) FROM (SELECT source, type, count(*), sum(gross_amount) AS bruto, sum(net_amount) AS neto FROM public.transactions GROUP BY source,type) item),
  'lotes_fuera_de_junta', (SELECT count(*) FROM public.due_payment_batches b JOIN public.households h ON h.id=b.household_id WHERE h.junta_id<>b.junta_id),
  'recibos_fuera_de_junta', (SELECT count(*) FROM public.due_provider_receipts r JOIN public.transactions t ON t.id=r.transaction_id WHERE t.junta_id<>r.junta_id)
);
SQL
}

expected=$(snapshot "$base")
pg_dump --format=custom --file="$tmp/base.dump" "$base"
sha256sum "$tmp/base.dump"
pg_restore --exit-on-error --dbname="$upgrade" "$tmp/base.dump"
[[ $(snapshot "$upgrade") == "$expected" ]]

for migration in "${pending[@]}"; do
  run_sql "$upgrade" -1 -f "$migration"
done
[[ $(snapshot "$upgrade") == "$expected" ]]
run_sql "$upgrade" -f scripts/test-v2-upgrade.sql
run_sql "$upgrade" -f scripts/test-audit-access.sql
run_sql "$upgrade" <<'SQL'
BEGIN;
SET LOCAL ROLE service_role;
DO $$
DECLARE
  receipt public.due_provider_receipts%ROWTYPE;
  refund_id bigint;
BEGIN
  SELECT * INTO STRICT receipt FROM public.due_provider_receipts
  WHERE provider_payment_id = 'synthetic-provider-payment';
  IF public.record_approved_due_payment_batch(receipt.batch_id, receipt.provider_payment_id, now())
      IS DISTINCT FROM receipt.transaction_id THEN
    RAISE EXCEPTION 'The original provider event changed its accounting movement after upgrade';
  END IF;
  refund_id := public.record_refunded_due_payment_batch(receipt.batch_id, receipt.provider_payment_id);
  IF refund_id IS NULL OR refund_id IS DISTINCT FROM public.record_refunded_due_payment_batch(receipt.batch_id, receipt.provider_payment_id) THEN
    RAISE EXCEPTION 'The original provider event did not refund idempotently after upgrade';
  END IF;
END;
$$;
ROLLBACK;
SQL

# The rollback target restores the contained schema, including privileges and
# the 1.x contract, without ever reverting the containment itself.
pg_restore --exit-on-error --dbname="$rollback" "$tmp/base.dump"
[[ $(snapshot "$rollback") == "$expected" ]]
[[ $(run_sql "$rollback" -Atc "SELECT has_function_privilege('anon','public.consume_rate_limit(text,integer,integer)','EXECUTE')") == f ]]
run_sql "$rollback" -f ../qa-evidence/probar-compatibilidad-contencion-c6dda2b.sql
printf 'PHASE0_UPGRADE_ROLLBACK=PASSED synthetic_data=true snapshot=%s\n' "$expected"
