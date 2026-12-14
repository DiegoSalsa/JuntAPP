import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const api = new URL(process.env.AUDIT_POSTGREST_URL ?? 'http://127.0.0.1:55476');
const db = new URL(process.env.AUDIT_DATABASE_URL ?? 'postgresql://postgres@127.0.0.1:55475/juntapp_restored');
for (const target of [api, db]) assert.equal(target.hostname, '127.0.0.1');
const secret = process.env.AUDIT_POSTGREST_JWT_SECRET;
assert.ok(secret?.length >= 32, 'AUDIT_POSTGREST_JWT_SECRET is required');

function token(role, sub) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const payload = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ role, sub, exp: Math.floor(Date.now() / 1000) + 1800 })}`;
  return `${payload}.${createHmac('sha256', secret).update(payload).digest('base64url')}`;
}

async function call(path, jwt, payload, headers = {}) {
  const response = await fetch(new URL(path, api), {
    headers: {
      ...(jwt ? { authorization: `Bearer ${jwt}` } : {}),
      ...(payload ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    ...(payload ? { method: 'POST', body: JSON.stringify(payload) } : {}),
  });
  const raw = await response.text();
  return { status: response.status, data: raw ? JSON.parse(raw) : null };
}

function sql(statement) {
  const result = spawnSync(process.env.DUE_TEST_PSQL || 'psql', ['-XAt', '-v', 'ON_ERROR_STOP=1', '--dbname', db.toString(), '-c', statement], { encoding: 'utf8' });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

const juntaA = '11111111-1111-4111-8111-111111111111';
const juntaB = '99999999-9999-4999-8999-999999999999';
const officialA = '33333333-3333-4333-8333-333333333333';
const officialB = '88888888-8888-4888-8888-888888888888';
const service = token('service_role');
const memberA = token('authenticated', officialA);
const memberB = token('authenticated', officialB);

const sensitivePaths = [
  'create_due_payment_batch', 'claim_due_batch_checkout', 'complete_due_batch_checkout',
  'record_manual_due_payment_batch', 'reverse_manual_household_dues',
  'record_approved_due_payment_batch', 'record_refunded_due_payment_batch',
  'record_approved_member_due', 'record_refunded_member_due', 'record_due_provider_receipt',
  'store_mercadopago_junta_account', 'get_mercadopago_junta_account',
  'connect_mercadopago_junta_account', 'disconnect_mercadopago_junta_account',
  'claim_mercadopago_refresh', 'complete_mercadopago_refresh',
  'upsert_mercadopago_operation', 'superadmin_member_counts', 'superadmin_due_summary',
  'superadmin_treasury_summary', 'consume_rate_limit', 'issue_superadmin_challenge',
  'verify_superadmin_challenge', 'redeem_superadmin_challenge', 'record_superadmin_operation',
];

for (const jwt of [null, memberA, memberB]) {
  const openapi = await call('/', jwt);
  assert.equal(openapi.status, 200);
  for (const routine of sensitivePaths) assert.ok(!openapi.data.paths[`/rpc/${routine}`], routine);
  assert.ok(!openapi.data.paths['/administrative_audit_events']);
  assert.ok(!openapi.data.paths['/superadmin_sessions']);
  assert.ok(openapi.data.paths['/rpc/get_public_website']);
}
const serverSchema = await call('/', service);
assert.equal(serverSchema.status, 200);
assert.ok(!serverSchema.data.paths['/rpc/set_manual_household_due']);
for (const routine of sensitivePaths) assert.ok(serverSchema.data.paths[`/rpc/${routine}`], routine);

for (const [jwt, own, foreign] of [[memberA, juntaA, juntaB], [memberB, juntaB, juntaA]]) {
  const visible = await call('/profiles?select=junta_id', jwt);
  assert.equal(visible.status, 200);
  assert.ok(visible.data.length > 0 && visible.data.every((row) => row.junta_id === own));
  assert.deepEqual(await call(`/member_dues?select=junta_id&junta_id=eq.${foreign}`, jwt), { status: 200, data: [] });
}

const actorHeader = { 'x-juntapp-audit-actor': officialA };
const period = sql("SELECT (date_trunc('month', now()) + interval '9 months')::date");
const ownHome = '22222222-2222-4222-8222-222222222222';
const ownEntry = { junta_id: juntaA, type: 'egreso', description: 'Caja de prueba', amount: 500, date: period, created_by: officialA };
assert.equal((await call('/transactions', memberA, ownEntry)).status, 201);
assert.equal((await call('/transactions', memberA, { ...ownEntry, created_by: officialB })).status, 403);
assert.equal((await call('/transactions', memberA, { ...ownEntry, junta_id: juntaB })).status, 403);
assert.equal((await call('/transactions', memberA, { ...ownEntry, provider_transaction_id: 'test' })).status, 403);
const manualScope = { p_junta_id: juntaA, p_household_id: ownHome, p_periods: [period], p_actor: officialA };
for (const boardPosition of ['secretario', 'dirigente']) {
  sql(`SET request.jwt.claim.role='service_role'; UPDATE public.profiles SET board_position='${boardPosition}' WHERE id='${officialA}'`);
  assert.equal((await call('/transactions', memberA, ownEntry)).status, 403);
  assert.equal((await call('/rpc/record_manual_due_payment_batch', service, { ...manualScope, p_method: 'cash' }, actorHeader)).status, 403);
  assert.equal((await call('/rpc/reverse_manual_household_dues', service, manualScope, actorHeader)).status, 403);
}
sql(`SET request.jwt.claim.role='service_role'; UPDATE public.profiles SET board_position='tesorero' WHERE id='${officialA}'`);
const batchRequest = {
  p_junta_id: juntaA,
  p_household_id: ownHome,
  p_periods: [period],
  p_request_key: `audit-concurrency-${randomUUID()}`,
  p_created_by: officialA,
};
const checkouts = await Promise.all(Array.from({ length: 5 }, () =>
  call('/rpc/create_due_payment_batch', service, batchRequest, actorHeader)));
assert.ok(checkouts.every(({ status, data }) => status === 200 && data === checkouts[0].data));
const batchId = checkouts[0].data;
const amount = sql(`SELECT total_amount FROM public.due_payment_batches WHERE id='${batchId}'`);
assert.ok(Number(amount) > 0);
const paymentId = `fixture-receipt-${randomUUID()}`;
const approvals = await Promise.all(Array.from({ length: 5 }, () =>
  call('/rpc/record_approved_due_payment_batch', service, {
    p_batch_id: batchId, p_payment_id: paymentId, p_paid_at: new Date().toISOString(),
  })));
assert.ok(approvals.every(({ status }) => status === 200));
assert.equal(sql(`SELECT count(*) FROM public.due_provider_receipts WHERE batch_id='${batchId}' AND state='applied'`), '1');
const refunds = await Promise.all(Array.from({ length: 5 }, () =>
  call('/rpc/record_refunded_due_payment_batch', service, { p_batch_id: batchId, p_payment_id: paymentId })));
assert.ok(refunds.every(({ status }) => status === 200));
assert.equal(sql(`SELECT count(*) FROM public.due_provider_receipts WHERE batch_id='${batchId}' AND state='refunded' AND refund_transaction_id IS NOT NULL`), '1');

sql(`SET request.jwt.claim.role = 'service_role';
  UPDATE public.juntas SET subscription_plan='juntapp_web' WHERE id='${juntaB}';
  INSERT INTO public.website_pages(junta_id, published) VALUES ('${juntaA}', true), ('${juntaB}', true)
  ON CONFLICT(junta_id) DO UPDATE SET published=true;`);
assert.deepEqual(await call('/rpc/get_public_website', null, { p_slug: 'due-test-junta' }), { status: 200, data: null });
assert.equal((await call('/rpc/get_public_website', null, { p_slug: 'due-test-junta-b' })).data.name, 'Junta de Pruebas B');
sql(`SET request.jwt.claim.role = 'service_role'; UPDATE public.juntas
     SET billing_mode='trial_then_subscription', trial_ends_at=now()-interval '1 minute' WHERE id='${juntaB}';`);
assert.deepEqual(await call('/rpc/get_public_website', null, { p_slug: 'due-test-junta-b' }), { status: 200, data: null });
assert.deepEqual(await call(`/website_pages?select=junta_id&junta_id=eq.${juntaB}`, memberB), { status: 200, data: [] });
const expiredCheckout = await call('/rpc/create_due_payment_batch', service, {
  p_junta_id: juntaB, p_household_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  p_periods: [period], p_request_key: randomUUID(), p_created_by: officialB,
}, { 'x-juntapp-audit-actor': officialB });
assert.equal(expiredCheckout.status, 403);

const email = `otp-${randomUUID()}@example.invalid`;
const first = randomUUID();
const second = randomUUID();
const issue = (nonce) => call('/rpc/issue_superadmin_challenge', service, { p_email: email, p_nonce: nonce, p_code_hash: 'fixture-hash' });
const redeem = (nonce, hash = 'fixture-hash') => call('/rpc/redeem_superadmin_challenge', service,
  { p_email: email, p_nonce: nonce, p_code_hash: hash, p_session_id: randomUUID() });
assert.deepEqual(await issue(first), { status: 200, data: true });
assert.deepEqual(await issue(second), { status: 200, data: false });
sql(`UPDATE public.superadmin_login_challenges SET issued_at = now()-interval '61 seconds' WHERE email='${email}'`);
assert.deepEqual(await issue(second), { status: 200, data: true });
assert.deepEqual(await redeem(first), { status: 200, data: false });
const simultaneous = await Promise.all(Array.from({ length: 8 }, () => redeem(second)));
assert.ok(simultaneous.every((result) => result.status === 200));
assert.equal(simultaneous.filter(({ data }) => data === true).length, 1);
assert.equal(sql(`SELECT count(*) FROM public.superadmin_sessions WHERE email='${email}' AND revoked_at IS NULL`), '1');

const expired = randomUUID();
sql(`UPDATE public.superadmin_login_challenges SET issued_at=now()-interval '61 seconds' WHERE email='${email}'`);
assert.deepEqual(await issue(expired), { status: 200, data: true });
sql(`UPDATE public.superadmin_login_challenges SET expires_at=now()-interval '1 second' WHERE email='${email}'`);
assert.deepEqual(await redeem(expired), { status: 200, data: false });

const exhausted = randomUUID();
sql(`UPDATE public.superadmin_login_challenges SET issued_at=now()-interval '61 seconds' WHERE email='${email}'`);
assert.deepEqual(await issue(exhausted), { status: 200, data: true });
for (let i = 0; i < 5; i += 1) assert.deepEqual(await redeem(exhausted, 'wrong-fixture-hash'), { status: 200, data: false });
assert.deepEqual(await redeem(exhausted), { status: 200, data: false });

const limiter = async (key) => {
  const response = await call('/rpc/consume_rate_limit', service, { p_key: key, p_limit: 2, p_window_seconds: 60 });
  assert.equal(response.status, 200);
  return response.data[0];
};
for (const key of [`audit-account:${email}`, `audit-ip:192.0.2.12:${email}`]) {
  const verifyWindow = async () => {
    const attempts = await Promise.all(Array.from({ length: 24 }, () => limiter(key)));
    assert.deepEqual(attempts.filter(({ allowed }) => allowed).map(({ remaining }) => remaining).sort(), [0, 1]);
    assert.ok(attempts.filter(({ allowed }) => !allowed).every(({ remaining }) => remaining === 0));
    assert.equal(new Set(attempts.map(({ reset_at }) => reset_at)).size, 1);
    assert.equal(sql(`SELECT hits FROM public.rate_limit_buckets WHERE bucket_key='${key}'`), '2');
  };
  await verifyWindow();
  sql(`UPDATE public.rate_limit_buckets SET expires_at=now()-interval '1 second' WHERE bucket_key='${key}'`);
  await verifyWindow();
}

sql(`UPDATE public.superadmin_sessions SET revoked_at=now() WHERE email='${email}'`);
const events = await call(`/administrative_audit_events?select=operation&actor=eq.superadmin:${email}`, service);
assert.equal(events.status, 200);
assert.deepEqual(events.data.map(({ operation }) => operation).sort(), ['superadmin.session_revoked', 'superadmin.signed_in']);

assert.equal(sql(`BEGIN;
  CREATE FUNCTION public.validation_acl_probe() RETURNS int LANGUAGE sql AS 'SELECT 1';
  SELECT count(*) FROM (VALUES ('anon'), ('authenticated'), ('service_role')) AS roles(role)
  WHERE has_function_privilege(role, 'public.validation_acl_probe()', 'EXECUTE');
  ROLLBACK;`).split(/\r?\n/).find((line) => /^\d+$/.test(line)), '0');

// Local credentials and merchant ID, with concurrent RPCs through real PostgREST.
const encryptionKey = randomUUID();
const merchant = 990001;
const accountParams = { p_junta_id: juntaA, p_encryption_key: encryptionKey };
const storeProvider = (access) => call('/rpc/store_mercadopago_junta_account', service, {
  ...accountParams, p_mercadopago_user_id: merchant, p_access_token: access,
  p_refresh_token: 'synthetic-refresh', p_public_key: 'synthetic-public',
  p_expires_at: new Date(Date.now() - 60_000).toISOString(),
});
const claimProvider = (id) => call('/rpc/claim_mercadopago_refresh', service, { ...accountParams, p_lease_id: id });
const completeProvider = (id, owner = merchant) => call('/rpc/complete_mercadopago_refresh', service, {
  ...accountParams, p_lease_id: id, p_mercadopago_user_id: owner,
  p_access_token: 'synthetic-renewed', p_refresh_token: null, p_public_key: null,
  p_expires_at: new Date(Date.now() + 3600_000).toISOString(),
});
const getProvider = () => call('/rpc/get_mercadopago_junta_account', service, accountParams);
assert.equal((await storeProvider('synthetic-original')).status, 204);
const leases = Array.from({ length: 8 }, () => randomUUID());
const claims = await Promise.all(leases.map(claimProvider));
assert.ok(claims.every(({ status }) => status === 200));
assert.equal(claims.filter(({ data }) => data.length === 1).length, 1);
const winningLease = leases[claims.findIndex(({ data }) => data.length === 1)];
assert.deepEqual(await completeProvider(winningLease, merchant + 1), { status: 200, data: false });
assert.deepEqual(await completeProvider(winningLease), { status: 200, data: true });
assert.deepEqual(await completeProvider(winningLease), { status: 200, data: false });
const renewed = (await getProvider()).data[0];
assert.equal(renewed.access_token, 'synthetic-renewed');
assert.equal(renewed.refresh_token, 'synthetic-refresh');
assert.equal(renewed.public_key, 'synthetic-public');

assert.equal((await storeProvider('synthetic-before-reconnect')).status, 204);
const staleLease = randomUUID();
assert.equal((await claimProvider(staleLease)).data.length, 1);
assert.equal((await storeProvider('synthetic-reconnected')).status, 204);
assert.deepEqual(await completeProvider(staleLease), { status: 200, data: false });
assert.equal((await getProvider()).data[0].access_token, 'synthetic-reconnected');

const expiredLease = randomUUID();
assert.equal((await claimProvider(expiredLease)).data.length, 1);
sql(`UPDATE public.mercadopago_junta_accounts SET refresh_lease_until=now()-interval '1 second' WHERE junta_id='${juntaA}'`);
const leaseBeforeDelete = randomUUID();
assert.equal((await claimProvider(leaseBeforeDelete)).data.length, 1);
assert.deepEqual(await completeProvider(expiredLease), { status: 200, data: false });
sql(`DELETE FROM public.mercadopago_junta_accounts WHERE junta_id='${juntaA}'`);
assert.deepEqual(await completeProvider(leaseBeforeDelete), { status: 200, data: false });
assert.deepEqual(await getProvider(), { status: 200, data: [] });

console.log('Real PostgREST: roles, tenant RLS, entitlement, checkout/payment/refund, OTP and OAuth concurrency, audit events and default ACL checked.');
