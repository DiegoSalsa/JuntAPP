#!/usr/bin/env bash
set -euo pipefail
umask 077

repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
state=${JUNTAPP_DEMO_DIR:-"$(mktemp -d -p "${TMPDIR:-/tmp}" juntapp-v2-XXXXXX)"}
port=${JUNTAPP_DEMO_PORT:-3202}
mkdir -p "$state"
state=$(cd "$state" && pwd)
case "$state/" in "$repo/"*) printf '%s\n' 'Usa un directorio de estado fuera del repositorio.' >&2; exit 1;; esac
if [[ -z ${JUNTAPP_DEMO_PASSWORD:-} ]]; then
  read -r -s -p 'Contraseña para las cuentas sintéticas (10 caracteres como mínimo): ' JUNTAPP_DEMO_PASSWORD
  printf '\n'
fi
if [[ ${#JUNTAPP_DEMO_PASSWORD} -lt 10 ]]; then
  printf '%s\n' 'La contraseña de demostración debe tener al menos 10 caracteres.' >&2
  exit 1
fi

export SUPABASE_EXPERIMENTAL_STACK_ENABLED=1
supabase() { npx --yes supabase@3.6.0 --workdir "$state" "$@"; }
if [[ -f "$state/stack-name" ]]; then
  read -r stack < "$state/stack-name"
else
  stack="juntapp-v2-$(node -p "require('node:crypto').randomBytes(4).toString('hex')")"
  printf '%s\n' "$stack" > "$state/stack-name"
fi

supabase stack start --stack "$stack" --runtime native --exclude functions,realtime,analytics,pooler,studio --eager > "$state/supabase.log" 2>&1 ||
  { printf 'Revisa el inicio del stack en %s/supabase.log\n' "$state" >&2; exit 1; }
supabase stack status --stack "$stack" --env --output-format text > "$state/stack.env"
set -a
source "$state/stack.env"
set +a
node -e "for (const key of ['API_URL','DB_URL']) if (new URL(process.env[key]).hostname !== '127.0.0.1') throw Error('El stack debe usar 127.0.0.1')"

if [[ ! -f "$state/schema-ready" ]]; then
  # Use a fresh database. A partial migration requires a new demo directory and stack.
  [[ $(psql "$DB_URL" -XAtq -v ON_ERROR_STOP=1 -c "SELECT to_regclass('public.juntas') IS NULL") == t ]] ||
    { printf '%s\n' 'Usa un directorio nuevo para aplicar las migraciones desde cero.' >&2; exit 1; }
  for migration in "$repo"/backend/supabase/migrations/*.sql; do
    psql "$DB_URL" -Xq -v ON_ERROR_STOP=1 -1 -f "$migration" >> "$state/migrations.log" 2>&1 ||
      { printf 'Migración fallida. Revisa %s/migrations.log\n' "$state" >&2; exit 1; }
  done
  psql "$DB_URL" -Xq -v ON_ERROR_STOP=1 -c "NOTIFY pgrst, 'reload schema'"
  touch "$state/schema-ready"
fi

unset MERCADOPAGO_ACCESS_TOKEN MERCADOPAGO_RECONCILIATION_TOKEN MERCADOPAGO_WEBHOOK_SECRET MERCADOPAGO_CLIENT_ID
unset MERCADOPAGO_CLIENT_SECRET MERCADOPAGO_CREDENTIALS_ENCRYPTION_KEY MERCADOPAGO_TEST_PAYER_EMAIL
unset NEXT_PUBLIC_MERCADOPAGO_PUBLIC_KEY RESEND_API_KEY PAYMENT_WEBHOOK_SECRET CRON_SECRET
unset JUNTAPP_GUEST_MP_SANDBOX JUNTAPP_GUEST_MP_TEST_TOKEN JUNTAPP_GUEST_MP_TEST_MERCHANT
unset JUNTAPP_GUEST_MP_WEBHOOK_SECRET JUNTAPP_GUEST_MP_ORIGIN JUNTAPP_GUEST_MP_SLUG
unset JUNTAPP_GUEST_MP_STAGING_SUPABASE_ORIGIN JUNTAPP_GUEST_MP_LIVE JUNTAPP_GUEST_MP_LIVE_ORIGIN
unset JUNTAPP_GUEST_MP_LIVE_SUPABASE_ORIGIN JUNTAPP_GUEST_MP_LIVE_WEBHOOK_SECRET
unset WEB_PUSH_VAPID_PRIVATE_KEY WEB_PUSH_VAPID_PUBLIC_KEY WEB_PUSH_VAPID_SEED SUPERADMIN_CODE_SECRET SUPERADMIN_SESSION_SECRET
export NEXT_PUBLIC_SUPABASE_URL="$API_URL" NEXT_PUBLIC_SUPABASE_ANON_KEY="${PUBLISHABLE_KEY:-$ANON_KEY}" SUPABASE_SERVICE_ROLE_KEY="${SECRET_KEY:-$SERVICE_ROLE_KEY}"
export JUNTAPP_LOCAL_ONLY=1 JUNTAPP_QR_DEMO=1 JUNTAPP_DEMO_PASSWORD
export NEXT_PUBLIC_APP_URL="http://127.0.0.1:$port" JUNTAPP_DEMO_FIXTURE="$state/fixture.json"

cd "$repo/juntapp-next"
if compgen -G '.env*' >/dev/null; then
  printf '%s\n' 'Usa un worktree limpio sin archivos .env para la demostración.' >&2
  exit 1
fi
npm ci --no-audit
if [[ ! -f "$JUNTAPP_DEMO_FIXTURE" ]]; then
  node scripts/seed-juntapp-v2.mjs
fi
# Only enroll the two verified synthetic organizations from this loopback fixture.
psql "$DB_URL" -Xq -v ON_ERROR_STOP=1 -c "INSERT INTO juntapp_private.guest_test_installation
  SELECT system_identifier::text,current_database(),'local' FROM pg_control_system() ON CONFLICT DO NOTHING"
node -e "
  const f=require(process.env.JUNTAPP_DEMO_FIXTURE);
  for(const entry of [f.org,f.other]){
    if(!/^[a-f0-9-]{36}$/.test(entry.junta_id)) throw Error('ID fixture inválido');
    process.stdout.write(\"INSERT INTO juntapp_private.guest_sandbox_juntas VALUES ('\"+entry.junta_id+\"') ON CONFLICT DO NOTHING;\n\");
  }
" | psql "$DB_URL" -Xq -v ON_ERROR_STOP=1
printf 'Stack local: %s\nEstado privado: %s\nPanel: %s/login?destino=gestion\n' "$stack" "$state" "$NEXT_PUBLIC_APP_URL"
npm run build
exec npm run start -- -H 127.0.0.1 -p "$port"
