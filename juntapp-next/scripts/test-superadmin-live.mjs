import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';

const postgrest = new URL(process.env.AUDIT_POSTGREST_URL ?? 'http://127.0.0.1:55476');
assert.equal(postgrest.hostname, '127.0.0.1');
const jwtSecret = process.env.AUDIT_POSTGREST_JWT_SECRET;
assert.ok(jwtSecret?.length >= 32);

const b64json = (data) => Buffer.from(JSON.stringify(data)).toString('base64url');
const hmac = (key, value) => createHmac('sha256', key).update(value).digest('base64url');
const sessionTtl = Math.floor(Date.now() / 1000) + 1800;
const signed = `${b64json({ alg: 'HS256', typ: 'JWT' })}.${b64json({ role: 'service_role', exp: sessionTtl })}`;
const serviceToken = `${signed}.${hmac(jwtSecret, signed)}`;
const codeSecret = randomBytes(32).toString('hex');
const sessionSecret = randomBytes(32).toString('hex');
const webhookSecret = randomBytes(32).toString('hex');
const config = readFileSync(new URL('../src/lib/superadmin-config.ts', import.meta.url), 'utf8');
const email = config.match(/email: '([^']+)'/)?.[1];
assert.ok(email);

// The bridge adapts Supabase's /rest/v1 prefix. Every query reaches PostgREST.
const bridge = createServer(async (request, response) => {
  if (!request.url?.startsWith('/rest/v1/')) return response.writeHead(404).end();
  try {
    const headers = new Headers();
    for (const key of ['authorization', 'content-type', 'accept', 'prefer', 'x-juntapp-audit-actor']) {
      if (typeof request.headers[key] === 'string') headers.set(key, request.headers[key]);
    }
    const parts = [];
    for await (const part of request) parts.push(part);
    const upstream = await fetch(new URL(request.url.slice('/rest/v1'.length), postgrest), {
      method: request.method,
      headers,
      ...(parts.length ? { body: Buffer.concat(parts) } : {}),
    });
    response.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/json' });
    response.end(Buffer.from(await upstream.arrayBuffer()));
  } catch {
    response.writeHead(502).end();
  }
});
bridge.listen(0, '127.0.0.1');
await once(bridge, 'listening');
const appPort = Number(process.env.AUDIT_NEXT_PORT ?? 55477);
const app = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '-p', String(appPort), '-H', '127.0.0.1'], {
  env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1',
    NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${bridge.address().port}`,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'local-test-anon-key', SUPABASE_SERVICE_ROLE_KEY: serviceToken,
    SUPERADMIN_CODE_SECRET: codeSecret, SUPERADMIN_SESSION_SECRET: sessionSecret,
    MERCADOPAGO_WEBHOOK_SECRET: webhookSecret },
  stdio: ['ignore', 'ignore', 'ignore'],
});
const base = `http://127.0.0.1:${appPort}`;

try {
  let ready = false;
  for (let attempt = 0; attempt < 60 && !ready; attempt += 1) {
    try { ready = (await fetch(`${base}/superadmin/login`)).ok; } catch { /* Next is starting. */ }
    if (!ready) await new Promise((resolve) => setTimeout(resolve, 350));
  }
  assert.ok(ready, 'Next did not start');

  const requestId = randomUUID();
  const oldTimestamp = '1700000000';
  const paymentDataId = '9988776655';
  const webhook = (signature) => fetch(`${base}/api/webhooks/mercadopago?type=payment&data.id=${paymentDataId}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-request-id': requestId, 'x-signature': signature },
    body: JSON.stringify({ user_id: '68254831' }), // Merchant absent from the disposable database.
  });
  assert.equal((await webhook(`ts=${oldTimestamp},v1=${'é'.repeat(64)}`)).status, 401);
  const signature = createHmac('sha256', webhookSecret)
    .update(`id:${paymentDataId};request-id:${requestId};ts:${oldTimestamp};`).digest('hex');
  assert.equal((await webhook(`ts=${oldTimestamp},v1=${signature}`)).status, 200);

  const nonce = randomUUID();
  const code = '618204';
  const codeHash = createHmac('sha256', codeSecret).update(`superadmin-code:${email}:${nonce}:${code}`).digest('hex');
  const seeded = await fetch(new URL('/rpc/issue_superadmin_challenge', postgrest), {
    method: 'POST', headers: { authorization: `Bearer ${serviceToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ p_email: email, p_nonce: nonce, p_code_hash: codeHash }),
  });
  assert.equal(seeded.status, 200);
  assert.equal(await seeded.json(), true);
  const now = Math.floor(Date.now() / 1000);
  const challenge = b64json({ kind: 'challenge', version: 2, nonce, email, issuedAt: now, expiresAt: now + 600 });
  const challengeCookie = `juntapp_superadmin_challenge=${challenge}.${hmac(codeSecret, `code:${challenge}`)}`;
  const verification = await Promise.all([1, 2].map((attempt) => fetch(`${base}/api/auth/superadmin-code/verify`, {
    method: 'POST', headers: { cookie: challengeCookie, 'content-type': 'application/json', 'x-real-ip': `192.0.2.${attempt}` },
    body: JSON.stringify({ email, code }),
  })));
  assert.deepEqual(verification.map(({ status }) => status).sort(), [200, 401]);
  const sessionCookie = verification.find(({ ok }) => ok).headers.getSetCookie()
    .find((cookie) => cookie.startsWith('juntapp_superadmin_session='));
  assert.ok(sessionCookie?.includes('HttpOnly'));
  const cookie = sessionCookie.split(';')[0];
  const panel = await fetch(`${base}/superadmin`, { headers: { cookie }, redirect: 'manual' });
  assert.equal(panel.status, 200);
  const logout = await fetch(`${base}/api/auth/superadmin-logout`, { method: 'POST', headers: { cookie } });
  assert.equal(logout.status, 200);
  const afterLogout = await fetch(`${base}/superadmin`, { headers: { cookie }, redirect: 'manual' });
  assert.ok([303, 307].includes(afterLogout.status));
  assert.equal(new URL(afterLogout.headers.get('location'), base).pathname, '/superadmin/login');
  console.log('Real Next.js and PostgREST: malformed webhook signature rejected, signed historical envelope accepted, one concurrent OTP verification won and logout revoked server access. External payments and email were not exercised.');
} finally {
  app.kill();
  bridge.closeAllConnections();
  bridge.close();
}
