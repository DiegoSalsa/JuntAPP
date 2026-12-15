import 'server-only';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/admin';
import { approvedCheckoutUrl, checkoutPreference, guestPaymentReference, parseGuestPayment, parseGuestPreferences, providerPaymentId } from '@/lib/guest-mp-contract';

type Sandbox = { token: string; merchant: number; origin: string; slug: string; secret: string };
type ReceiptScope = { p_slug: string; p_receipt: string; p_operation: string };
type GuestContext = {
  id: string; amount: number; merchant: number; state: string; checkout?: string | null;
  createdAt: string; expiresAt: string; preference?: string | null; providerState?: string | null;
};

export function guestSandboxConfig(): Sandbox | null {
  if (process.env.JUNTAPP_GUEST_MP_SANDBOX !== '1') return null;
  const token = process.env.JUNTAPP_GUEST_MP_TEST_TOKEN;
  const secret = process.env.JUNTAPP_GUEST_MP_WEBHOOK_SECRET;
  const slug = process.env.JUNTAPP_GUEST_MP_SLUG;
  const merchant = Number(process.env.JUNTAPP_GUEST_MP_TEST_MERCHANT);
  const declared = process.env.JUNTAPP_GUEST_MP_ORIGIN;
  if (!token?.startsWith('TEST-') || !secret || secret.length < 24 || !slug || !/^[a-z0-9-]{1,120}$/.test(slug) ||
      !Number.isSafeInteger(merchant) || merchant <= 0 || !declared) return null;
  try {
    const address = new URL(declared);
    if (address.protocol !== 'https:' || address.origin !== declared || address.username || address.password ||
        ['127.0.0.1','[::1]','localhost'].includes(address.hostname)) return null;
    return { token, merchant, origin: address.origin, slug, secret };
  } catch {
    return null;
  }
}

export async function guestSandboxFor(slug: string) {
  const config = guestSandboxConfig();
  if (config?.slug !== slug) return null;
  const { data } = await createAdminClient().rpc('guest_checkout_available', { p_slug: slug, p_merchant: config.merchant });
  return data === true ? config : null;
}

async function providerJson(config: Sandbox, pathname: string, init: RequestInit = {}) {
  const response = await fetch(new URL(pathname, 'https://api.mercadopago.com'), {
    ...init,
    headers: { ...init.headers, Authorization: 'Bearer ' + config.token, Accept: 'application/json' },
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error('Mercado Pago no pudo confirmar la operación de prueba.');
  return await response.json() as unknown;
}

async function getContext(scope: ReceiptScope) {
  const { data, error } = await createAdminClient().rpc('guest_mp_checkout_context', scope);
  if (error || !data) return null;
  return data as GuestContext;
}

async function findPreferences(config: Sandbox, operation: string) {
  const query = new URLSearchParams({ external_reference: guestPaymentReference(operation), limit: '10' });
  const matches = parseGuestPreferences(await providerJson(config, '/checkout/preferences/search?' + query), config.merchant, operation);
  if (!matches) throw new Error('Mercado Pago devolvió preferencias que no podemos verificar.');
  return matches;
}

export async function startGuestSandboxCheckout(config: Sandbox, scope: ReceiptScope) {
  const context = await getContext(scope);
  if (!context || context.merchant !== config.merchant || !['pending','preference_created'].includes(context.state)) return null;
  const client = createAdminClient();
  const claimed = await client.rpc('guest_mp_claim', { ...scope, p_merchant: config.merchant });
  if (claimed.error || !claimed.data) throw new Error('El cobro está ocupado o vencido. Revisa la operación antes de reintentar.');
  const lease = claimed.data as { ready: boolean; attempt: number; checkout_url?: string };
  if (lease.ready) return lease.checkout_url && approvedCheckoutUrl(lease.checkout_url) ? lease.checkout_url : null;

  const info = checkoutPreference({ amount: Number(context.amount), operation: scope.p_operation, slug: scope.p_slug,
    origin: config.origin, createdAt: context.createdAt, expiresAt: context.expiresAt });
  const matches = context.state === 'preference_created' ? await findPreferences(config, scope.p_operation) : [];
  if (matches.length > 1) throw new Error('La operación tiene varias preferencias de prueba y requiere conciliación.');
  const restored = matches[0];
  if (restored && Math.floor(Date.parse(restored.expiration_date_to) / 1_000) !== Math.floor(Date.parse(context.expiresAt) / 1_000)) {
    throw new Error('La vigencia de la preferencia no coincide con la reserva.');
  }
  const provider = restored
    ? await providerJson(config, '/checkout/preferences/' + encodeURIComponent(restored.id))
    : await providerJson(config, '/checkout/preferences', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Idempotency-Key': 'guest:' + scope.p_operation + ':' + lease.attempt },
      body: JSON.stringify(info),
    });
  const decoded = z.object({ id: z.string().min(1).max(140), init_point: z.string().refine(approvedCheckoutUrl) }).safeParse(provider);
  if (!decoded.success || (restored && decoded.data.id !== restored.id)) {
    throw new Error('Mercado Pago devolvió una preferencia no válida.');
  }
  const completed = await client.rpc('complete_due_batch_checkout', {
    p_batch_id: context.id, p_attempt: lease.attempt, p_preference_id: decoded.data.id,
    p_url: decoded.data.init_point, p_expires_at: context.expiresAt,
  });
  if (completed.error) throw new Error('La preferencia se está recuperando. Vuelve a consultar la operación.');
  return decoded.data.init_point;
}

async function recordPayment(config: Sandbox, raw: unknown, expectedOperation?: string, expectedId?: string) {
  const verified = parseGuestPayment(raw, config.merchant, expectedOperation, expectedId);
  if (!verified) return false;
  const { data, error } = await createAdminClient().rpc('guest_mp_record_payment', {
    p_operation: verified.operation, p_merchant: config.merchant, p_payment: verified.id,
    p_status: verified.status, p_amount: verified.transaction_amount, p_currency: verified.currency_id,
    p_live: verified.live_mode, p_confirmed: verified.date_approved ?? null, p_refunded: verified.transaction_amount_refunded,
  });
  if (error) throw new Error('No pudimos conciliar el pago del invitado.');
  return data === true;
}

export async function acceptGuestSandboxNotification(config: Sandbox, id: string) {
  if (!providerPaymentId.safeParse(id).success) return false;
  return recordPayment(config, await providerJson(config, '/v1/payments/' + id), undefined, id);
}

export async function reconcileGuestSandbox(config: Sandbox, scope: ReceiptScope) {
  const ctx = await getContext(scope);
  if (!ctx || ctx.merchant !== config.merchant || ctx.state === 'pending') return;
  const reference = guestPaymentReference(scope.p_operation);
  const params = new URLSearchParams({ external_reference: reference, sort: 'date_created', criteria: 'desc', limit: '10' });
  const search = z.object({ results: z.array(z.object({ id: z.coerce.string().pipe(providerPaymentId) })), paging: z.object({ total: z.number() }) })
    .safeParse(await providerJson(config, '/v1/payments/search?' + params));
  if (!search.success) throw new Error('Mercado Pago devolvió una búsqueda que no podemos verificar.');
  let canRelease = search.data.paging.total <= search.data.results.length;
  const payments = await Promise.all(search.data.results.map(async ({ id }) => ({ id, raw: await providerJson(config, '/v1/payments/' + id) })));
  for (const { id, raw } of payments) {
    const verified = parseGuestPayment(raw, config.merchant, scope.p_operation, id);
    if (!verified || !['cancelled','rejected'].includes(verified.status)) canRelease = false;
    if (verified) await recordPayment(config, raw, scope.p_operation, id);
  }
  if (canRelease && Date.parse(ctx.expiresAt) <= Date.now() && ctx.state === 'preference_created') {
    const matches = await findPreferences(config, scope.p_operation);
    if (matches.length > 0 && matches.every(({ expiration_date_to }) => Date.parse(expiration_date_to) <= Date.now()) &&
        (!ctx.preference || matches.some(({ id }) => id === ctx.preference))) {
      const result = await createAdminClient().rpc('guest_mp_close_expired', { ...scope, p_merchant: config.merchant, p_preference: ctx.preference ?? null });
      if (result.error) throw new Error('No pudimos cerrar la reserva vencida.');
    }
  }
}
