import { createHash, randomBytes } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/admin';
import { rateLimit } from '@/lib/rate-limit';
import { requestClientKey } from '@/lib/request-client-key';
import { qrDemoEnabled, qrDemoSameOrigin } from '@/lib/junta-v2';

const headers = { 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer' };
const token = z.string().regex(/^[a-zA-Z0-9_-]{43}$/);
const slug = z.string().regex(/^[a-z0-9-]{1,120}$/);
const periods = z.array(z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])-01$/)).min(1).max(12);
const cookie = 'juntapp_demo_pago';
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const unavailable = (error = 'El acceso no está disponible. Vuelve a elegir tu domicilio.') => NextResponse.json({ error }, { status: 404, headers });
const slowDown = () => NextResponse.json({ error: 'Espera un momento y vuelve a intentar.' }, { status: 429, headers });
const schema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('search'), slug, query: z.string().trim().min(5).max(120) }),
  z.object({ operation: z.literal('address'), slug, address: z.string().trim().min(3).max(260) }),
  z.object({ operation: z.literal('exchange'), slug, secret: token }),
  z.object({ operation: z.literal('reset'), slug }),
  z.object({ operation: z.literal('quote'), slug, periods }),
  z.object({ operation: z.literal('reserve'), slug, periods, amount: z.number().int().positive().max(12_000_000) }),
  z.object({ operation: z.literal('confirm'), slug, reference: z.uuid() }),
]);

function setSession(request: NextRequest, response: NextResponse, session: string, maxAge: number) {
  response.cookies.set(cookie, session, {
    httpOnly: true, secure: request.nextUrl.protocol === 'https:', sameSite: 'strict', path: '/api/cuotas-demo', maxAge,
  });
  return response;
}

export async function GET(request: NextRequest) {
  const route = slug.safeParse(request.nextUrl.searchParams.get('slug'));
  const session = token.safeParse(request.cookies.get(cookie)?.value);
  const reference = request.nextUrl.searchParams.get('operation');
  if (!qrDemoEnabled() || !route.success || !session.success || (reference && !z.uuid().safeParse(reference).success)) return unavailable();
  const key = digest(session.data);
  if (!(await rateLimit('guest:status:' + key, 30, 60_000)).allowed) return slowDown();
  const client = createAdminClient();
  const result = reference
    ? await client.rpc('guest_due_result', { p_slug: route.data, p_session: key, p_operation: reference })
    : await client.rpc('pay_pass_quote', { p_slug: route.data, p_session: key });
  if (result.error || !result.data) return unavailable();
  return NextResponse.json(result.data, { headers });
}

export async function POST(request: NextRequest) {
  if (!qrDemoEnabled() || !qrDemoSameOrigin(request)) return unavailable();
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Campos de pago inválidos.' }, { status: 400, headers });
  const input = parsed.data;
  if (input.operation === 'reset') return setSession(request, NextResponse.json({ ok: true }, { headers }), '', 0);

  const origin = digest(requestClientKey(request));
  const scope = 'guest:' + input.operation + ':';
  if (!(await rateLimit(scope + origin, input.operation === 'search' ? 24 : 12, 60_000)).allowed ||
      !(await rateLimit(scope + input.slug, input.operation === 'search' ? 180 : 90, 60_000)).allowed) return slowDown();

  const client = createAdminClient();
  if (input.operation === 'search') {
    const { data, error } = await client.rpc('search_pay_addresses', { p_slug: input.slug, p_query: input.query });
    if (error) return unavailable('No pudimos buscar direcciones. Vuelve a intentar.');
    return NextResponse.json({ addresses: (data ?? []).map((row: { address: string }) => row.address) }, { headers });
  }

  if (input.operation === 'exchange' || input.operation === 'address') {
    const target = input.operation === 'exchange' ? digest(input.secret) : digest(input.address);
    if (!(await rateLimit('guest:redeem:' + input.slug + ':' + target, 10, 60_000)).allowed) return slowDown();
    const session = randomBytes(32).toString('base64url');
    const args = { p_slug: input.slug, p_session: digest(session) };
    const opened = input.operation === 'exchange'
      ? await client.rpc('exchange_pay_pass', { ...args, p_digest: target })
      : await client.rpc('open_pay_address', { ...args, p_address: input.address });
    if (opened.error || opened.data !== true) return unavailable('La dirección o el enlace ya no están disponibles.');
    const quote = await client.rpc('pay_pass_quote', args);
    if (quote.error || !quote.data) return unavailable();
    return setSession(request, NextResponse.json(quote.data, { headers }), session, 900);
  }

  const session = token.safeParse(request.cookies.get(cookie)?.value);
  if (!session.success) return unavailable();
  const key = digest(session.data);
  if (!(await rateLimit(scope + key, 10, 60_000)).allowed) return slowDown();
  const args = { p_slug: input.slug, p_session: key };
  const result = input.operation === 'reserve'
    ? await client.rpc('guest_due_checkout', { ...args, p_periods: input.periods, p_expected: input.amount })
    : input.operation === 'confirm'
      ? await client.rpc('guest_due_result', { ...args, p_operation: input.reference, p_decision: 'approved' })
      : await client.rpc('pay_pass_quote', { ...args, p_periods: input.periods });
  if (result.error?.code === '22023') return NextResponse.json({ error: result.error.message }, { status: 409, headers });
  if (result.error || !result.data) return unavailable();
  const response = NextResponse.json(result.data, { headers });
  return input.operation === 'reserve' ? setSession(request, response, session.data, 86_400) : response;
}
