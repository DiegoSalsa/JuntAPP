import { createHash, randomBytes } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/admin';
import { rateLimit } from '@/lib/rate-limit';
import { requestClientKey } from '@/lib/request-client-key';
import { qrDemoEnabled, qrDemoSameOrigin } from '@/lib/junta-v2';
import { guestSandboxConfig, guestSandboxFor, reconcileGuestSandbox, startGuestSandboxCheckout } from '@/lib/guest-mp';

const headers = { 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer' };
const token = z.string().regex(/^[a-zA-Z0-9_-]{43}$/);
const slug = z.string().regex(/^[a-z0-9-]{1,120}$/);
const periods = z.array(z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])-01$/)).min(1).max(12);
const selectionCookie = 'juntapp_demo_pago';
const recoveryCookie = 'juntapp_pago_recibos';
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const randomToken = () => randomBytes(32).toString('base64url');
const unavailable = (error = 'El acceso no está disponible. Vuelve a elegir tu domicilio.') => NextResponse.json({ error }, { status: 404, headers });
const slowDown = () => NextResponse.json({ error: 'Espera un momento y vuelve a intentar.' }, { status: 429, headers });
const schema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('search'), slug, query: z.string().trim().min(5).max(120) }),
  z.object({ operation: z.literal('address'), slug, address: z.string().trim().min(3).max(260) }),
  z.object({ operation: z.literal('exchange'), slug, secret: token }),
  z.object({ operation: z.literal('reset'), slug }),
  z.object({ operation: z.literal('quote'), slug, periods, selection: token.optional() }),
  z.object({ operation: z.literal('reserve'), slug, periods, amount: z.number().int().positive().max(12_000_000), selection: token.optional() }),
  z.object({ operation: z.enum(['confirm','checkout','reconcile']), slug, reference: z.uuid() }),
]);

function setCookie(request: NextRequest, response: NextResponse, name: string, value: string, maxAge: number) {
  response.cookies.set(name, value, {
    httpOnly: true, secure: request.nextUrl.protocol === 'https:',
    sameSite: name === recoveryCookie ? 'lax' : 'strict', path: '/api/cuotas-demo', maxAge,
  });
  return response;
}

export async function GET(request: NextRequest) {
  const route = slug.safeParse(request.nextUrl.searchParams.get('slug'));
  const reference = request.nextUrl.searchParams.get('operation');
  const receipt = token.safeParse(request.cookies.get(recoveryCookie)?.value);
  const session = token.safeParse(request.cookies.get(selectionCookie)?.value);
  if (!route.success || (reference && !z.uuid().safeParse(reference).success)) return unavailable();
  const config = guestSandboxConfig();
  if (!qrDemoEnabled() && config?.slug !== route.data) return unavailable();
  if (!receipt.success && !session.success) return unavailable();
  const key = digest(receipt.data ?? session.data!);
  if (!(await rateLimit('guest:status:' + key, 30, 60_000)).allowed) return slowDown();

  const client = createAdminClient();
  if (receipt.success && (reference || request.nextUrl.searchParams.get('recover') === '1')) {
    const result = await client.rpc('guest_checkout_status', { p_slug: route.data, p_receipt: key, p_operation: reference });
    if (result.data) return NextResponse.json(result.data, { headers });
    if (reference || result.error) return unavailable();
  }
  if (!session.success || reference) return unavailable();
  const result = await client.rpc('pay_pass_quote', { p_slug: route.data, p_session: digest(session.data) });
  return result.error || !result.data ? unavailable() : NextResponse.json(result.data, { headers });
}

export async function POST(request: NextRequest) {
  const local = qrDemoEnabled() && qrDemoSameOrigin(request);
  const configured = guestSandboxConfig();
  const sandboxOrigin = configured && request.headers.get('origin') === configured.origin;
  if (!local && !sandboxOrigin) return unavailable();
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Campos de pago inválidos.' }, { status: 400, headers });
  const input = parsed.data;
  const config = sandboxOrigin && configured.slug === input.slug ? configured : null;
  if (!local && !config) return unavailable();
  if (input.operation === 'reset') return setCookie(request, NextResponse.json({ ok: true }, { headers }), selectionCookie, '', 0);

  const origin = digest(requestClientKey(request));
  const scope = 'guest:' + input.operation + ':';
  if (!(await rateLimit(scope + origin, input.operation === 'search' ? 24 : 16, 60_000)).allowed ||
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
    const selection = randomToken();
    const args = { p_slug: input.slug, p_session: digest(selection) };
    const opened = input.operation === 'exchange'
      ? await client.rpc('exchange_pay_pass', { ...args, p_digest: target })
      : await client.rpc('open_pay_address', { ...args, p_address: input.address });
    if (opened.error || opened.data !== true) return unavailable('La dirección o el enlace ya no están disponibles.');
    const quote = await client.rpc('pay_pass_quote', args);
    if (quote.error || !quote.data) return unavailable();
    const receipt = token.safeParse(request.cookies.get(recoveryCookie)?.value);
    const response = NextResponse.json({ ...quote.data, selection }, { headers });
    setCookie(request, response, selectionCookie, selection, 900);
    if (!receipt.success) setCookie(request, response, recoveryCookie, randomToken(), 90_000);
    return response;
  }

  const receipt = token.safeParse(request.cookies.get(recoveryCookie)?.value);
  if ('reference' in input) {
    if (!receipt.success) return unavailable();
    const args = { p_slug: input.slug, p_receipt: digest(receipt.data), p_operation: input.reference };
    if (!(await rateLimit(scope + args.p_receipt, 10, 60_000)).allowed) return slowDown();
    if (input.operation === 'confirm' && !local) return unavailable();
    if (input.operation === 'checkout' || input.operation === 'reconcile') {
      if (!config) return unavailable();
      try {
        if (input.operation === 'checkout') {
          const checkout = await startGuestSandboxCheckout(config, args);
          return checkout ? NextResponse.json({ checkout }, { headers }) : unavailable();
        }
        await reconcileGuestSandbox(config, args);
      } catch {
        return NextResponse.json({ error: 'Mercado Pago aún no pudo verificar la operación. Puedes consultarla nuevamente.' }, { status: 409, headers });
      }
    }
    const result = await client.rpc('guest_checkout_status', { ...args, p_simulate: input.operation === 'confirm' });
    return result.error || !result.data ? unavailable() : NextResponse.json(result.data, { headers });
  }

  const session = token.safeParse(input.selection ?? request.cookies.get(selectionCookie)?.value);
  if (!session.success) return unavailable();
  const args = { p_slug: input.slug, p_session: digest(session.data) };
  if (!(await rateLimit(scope + args.p_session, 10, 60_000)).allowed) return slowDown();
  if (input.operation === 'reserve') {
    if (!receipt.success) return unavailable();
    const budget = await client.rpc('guest_consume_household_budget', args);
    if (budget.error || budget.data === null) return unavailable();
    if (budget.data !== true) return slowDown();
    const eligible = config ? await guestSandboxFor(input.slug) : null;
    if (!local && !eligible) return unavailable();
    const result = await client.rpc('guest_reserve_checkout', {
      ...args, p_receipt: digest(receipt.data), p_periods: input.periods, p_expected: input.amount,
      p_provider: eligible ? 'mp_sandbox' : 'simulated', p_merchant: eligible?.merchant ?? null,
    });
    if (result.error?.code === '22023' || result.error?.code === 'P0001') {
      return NextResponse.json({ error: result.error.code === '22023' ? result.error.message : 'La selección ya no está disponible.' }, { status: 409, headers });
    }
    if (result.error || !result.data) return unavailable();
    const response = NextResponse.json({ ...result.data, provider: eligible ? 'mp_sandbox' : 'simulated' }, { headers });
    return setCookie(request, response, recoveryCookie, receipt.data, 90_000);
  }
  const result = await client.rpc('pay_pass_quote', { ...args, p_periods: input.periods });
  if (result.error?.code === '22023') return NextResponse.json({ error: result.error.message }, { status: 409, headers });
  return result.error || !result.data ? unavailable() : NextResponse.json(result.data, { headers });
}
