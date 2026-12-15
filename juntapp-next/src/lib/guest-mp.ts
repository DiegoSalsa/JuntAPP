import 'server-only';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/admin';
import { getJuntaMercadoPagoAccount } from '@/lib/mercadopago-connect';
import { qrDemoEnabled } from '@/lib/junta-v2';
import { approvedCheckoutUrl, checkoutPreference, guestPaymentReference, parseGuestPayment, parseGuestPreferences, providerPaymentId } from '@/lib/guest-mp-contract';

export type GuestProvider = 'simulated' | 'mp_sandbox' | 'mp_live';
type OnlineProvider = Exclude<GuestProvider, 'simulated'>;
type Portal = { junta: string; slug: string; merchant: number; provider: OnlineProvider; origin: string };
type MercadoPago = Portal & { token: string; live: boolean };
type ReceiptScope = { p_slug: string; p_receipt: string; p_operation: string };
type GuestContext = {
  id: string; operation: string; junta: string; slug: string; provider: OnlineProvider;
  amount: number; merchant: number; state: string; checkout?: string | null;
  createdAt: string; expiresAt: string; attempt: number; preference?: string | null; providerState?: string | null;
};
type Job = GuestContext & { lease: string; knownPayments: string[] };
type Outcome = 'verified' | 'waiting' | 'credential_unavailable' | 'provider_error' | 'provider_exception' | 'invalid_response' | 'timeout';

const day = 86_400_000;
const slugPattern = /^[a-z0-9-]{1,120}$/;
const paymentSearch = z.object({
  results: z.array(z.object({ id: z.coerce.string().pipe(providerPaymentId) })).max(10),
  paging: z.object({ total: z.number().int().nonnegative() }),
});

// RC1 intentionally requires a reviewed code change before any live provider calls.
function liveReleaseApproved(): boolean { return false; }

function httpsOrigin(value: string | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value && !url.username && !url.password &&
      !['127.0.0.1','[::1]','localhost'].includes(url.hostname) ? url.origin : null;
  } catch { return null; }
}

function sandboxEnvironment() {
  if (process.env.JUNTAPP_GUEST_MP_SANDBOX !== '1' || process.env.JUNTAPP_DEPLOYMENT_ENV !== 'staging') return null;
  const db = httpsOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const staging = httpsOrigin(process.env.JUNTAPP_GUEST_MP_STAGING_SUPABASE_ORIGIN);
  const origin = httpsOrigin(process.env.JUNTAPP_GUEST_MP_ORIGIN);
  const token = process.env.JUNTAPP_GUEST_MP_TEST_TOKEN;
  const secret = process.env.JUNTAPP_GUEST_MP_WEBHOOK_SECRET;
  const slug = process.env.JUNTAPP_GUEST_MP_SLUG;
  const merchant = Number(process.env.JUNTAPP_GUEST_MP_TEST_MERCHANT);
  if (!origin || !db || db !== staging || !token?.startsWith('TEST-') || !secret || secret.length < 24 ||
      !slug || !slugPattern.test(slug) || !Number.isSafeInteger(merchant) || merchant <= 0) return null;
  return { origin, token, secret, merchant, slug };
}

function liveEnvironment() {
  if (!liveReleaseApproved() || process.env.JUNTAPP_GUEST_MP_LIVE !== '1' || process.env.JUNTAPP_DEPLOYMENT_ENV !== 'production') return null;
  const db = httpsOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const origin = httpsOrigin(process.env.JUNTAPP_GUEST_MP_LIVE_ORIGIN);
  const secret = process.env.JUNTAPP_GUEST_MP_LIVE_WEBHOOK_SECRET;
  return db && db === httpsOrigin(process.env.JUNTAPP_GUEST_MP_LIVE_SUPABASE_ORIGIN) && origin && secret && secret.length >= 24
    ? { origin, secret } : null;
}

export function guestWebhookSecret(live: boolean) {
  return live ? liveEnvironment()?.secret : sandboxEnvironment()?.secret;
}

export function guestWebhookSlug() { return sandboxEnvironment()?.slug; }

async function portalAccess(slug: string, provider: GuestProvider, merchant?: number, acceptNew = true) {
  const { data, error } = await createAdminClient().rpc('guest_payment_portal', {
    p_slug: slug, p_provider: provider, p_merchant: merchant ?? null, p_new: acceptNew,
  });
  if (error) throw new Error('No fue posible verificar la habilitación de los pagos invitados.');
  return data as { junta: string; slug: string; merchant: number } | null;
}

export async function guestOnlinePortal(slug: string, acceptNew = true, expected?: OnlineProvider): Promise<Portal | null> {
  if (!slugPattern.test(slug)) return null;
  const sandbox = expected !== 'mp_live' ? sandboxEnvironment() : null;
  if (sandbox?.slug === slug) {
    const portal = await portalAccess(slug, 'mp_sandbox', sandbox.merchant, acceptNew);
    if (portal) return { ...portal, provider: 'mp_sandbox', origin: sandbox.origin };
  }
  const live = expected !== 'mp_sandbox' ? liveEnvironment() : null;
  if (!live) return null;
  const portal = await portalAccess(slug, 'mp_live', undefined, acceptNew);
  return portal && { ...portal, provider: 'mp_live', origin: live.origin };
}

export async function guestLocalPortal(slug: string, acceptNew = true) {
  return qrDemoEnabled() && !!(await portalAccess(slug, 'simulated', undefined, acceptNew));
}

async function merchantConfig(portal: Portal): Promise<MercadoPago | null> {
  if (portal.provider === 'mp_sandbox') {
    const env = sandboxEnvironment();
    return env && env.slug === portal.slug && env.merchant === portal.merchant
      ? { ...portal, token: env.token, live: false } : null;
  }
  if (!liveEnvironment()) return null;
  const account = await getJuntaMercadoPagoAccount(portal.junta);
  if (String(account?.mercadopago_user_id) !== String(portal.merchant) || !account?.access_token.startsWith('APP_USR-')) return null;
  return { ...portal, token: account.access_token, live: true };
}

async function providerJson(config: MercadoPago, pathname: string, deadline: AbortSignal, init: RequestInit = {}) {
  const response = await fetch(new URL(pathname, 'https://api.mercadopago.com'), {
    ...init,
    headers: { ...init.headers, Authorization: 'Bearer ' + config.token, Accept: 'application/json' },
    redirect: 'error', cache: 'no-store', signal: AbortSignal.any([deadline, AbortSignal.timeout(7_000)]),
  });
  if (!response.ok) throw new Error('Mercado Pago no pudo confirmar la operación.');
  return await response.json() as unknown;
}

async function getContext(scope: ReceiptScope) {
  const { data, error } = await createAdminClient().rpc('guest_mp_checkout_context', scope);
  if (error) throw new Error('No pudimos leer la operación de pago.');
  return data as GuestContext | null;
}

async function findPreferences(config: MercadoPago, operation: string, signal: AbortSignal) {
  const query = new URLSearchParams({ external_reference: guestPaymentReference(operation), limit: '10' });
  return parseGuestPreferences(await providerJson(config, '/checkout/preferences/search?' + query, signal),
    config.merchant, operation, config.live);
}

function matchesContext(context: GuestContext, portal: Portal) {
  return context.junta === portal.junta && context.provider === portal.provider && Number(context.merchant) === portal.merchant;
}

export async function startGuestProviderCheckout(portal: Portal, scope: ReceiptScope) {
  const context = await getContext(scope);
  if (!context || !matchesContext(context, portal) || !['pending','preference_created'].includes(context.state)) return null;
  const config = await merchantConfig(portal);
  if (!config) return null;
  const client = createAdminClient();
  const claimed = await client.rpc('guest_mp_claim', { ...scope, p_merchant: config.merchant });
  if (claimed.error || !claimed.data) throw new Error('El cobro está ocupado o vencido. Revisa la operación antes de reintentar.');
  const lease = claimed.data as { ready: boolean; attempt: number; checkout_url?: string };
  if (lease.ready) return lease.checkout_url && approvedCheckoutUrl(lease.checkout_url, config.live) ? lease.checkout_url : null;

  const signal = AbortSignal.timeout(18_000);
  const matches = context.state === 'preference_created' ? await findPreferences(config, scope.p_operation, signal) : [];
  if (!matches || matches.length > 1) throw new Error('La operación requiere conciliación antes de repetir el cobro.');
  const restored = matches[0];
  if (restored && Math.floor(Date.parse(restored.expiration_date_to) / 1_000) !== Math.floor(Date.parse(context.expiresAt) / 1_000)) {
    throw new Error('La vigencia de la preferencia no coincide con la reserva.');
  }
  const raw = restored
    ? await providerJson(config, '/checkout/preferences/' + encodeURIComponent(restored.id), signal)
    : await providerJson(config, '/checkout/preferences', signal, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Idempotency-Key': 'guest:' + scope.p_operation + ':' + lease.attempt },
      body: JSON.stringify(checkoutPreference({ amount: Number(context.amount), operation: scope.p_operation, slug: scope.p_slug,
        origin: config.origin, createdAt: context.createdAt, expiresAt: context.expiresAt, live: config.live })),
    });
  const decoded = z.object({ id: z.string().min(1).max(140), init_point: z.string().refine(url => approvedCheckoutUrl(url, config.live)) }).safeParse(raw);
  if (!decoded.success || (restored && decoded.data.id !== restored.id)) throw new Error('Mercado Pago devolvió una preferencia no válida.');
  const completed = await client.rpc('complete_due_batch_checkout', {
    p_batch_id: context.id, p_attempt: lease.attempt, p_preference_id: decoded.data.id,
    p_url: decoded.data.init_point, p_expires_at: context.expiresAt,
  });
  if (completed.error) throw new Error('La preferencia se está recuperando. Vuelve a consultar la operación.');
  return decoded.data.init_point;
}

async function recordPayment(config: MercadoPago, verified: NonNullable<ReturnType<typeof parseGuestPayment>>) {
  const { data, error } = await createAdminClient().rpc('guest_record_mp_observation', {
    p_operation: verified.operation, p_junta: config.junta, p_merchant: config.merchant, p_payment: verified.id,
    p_status: verified.status, p_amount: verified.transaction_amount, p_currency: verified.currency_id,
    p_live: verified.live_mode, p_confirmed: verified.date_approved ?? null,
    p_refunded: verified.transaction_amount_refunded, p_updated: verified.date_last_updated ?? null,
  });
  if (error) throw new Error('No pudimos conciliar el pago del invitado.');
  return data === true;
}

export async function acceptGuestProviderNotification(portal: Portal, id: string, topic: 'payment'|'chargeback') {
  const config = await merchantConfig(portal);
  if (!config) throw new Error('La conexión del comercio dejó de estar disponible.');
  const signal = AbortSignal.timeout(10_000);
  if (topic === 'payment') {
    const raw = await providerJson(config, '/v1/payments/' + id, signal);
    const verified = parseGuestPayment(raw, config.merchant, undefined, id, config.live);
    return !!verified && await recordPayment(config, verified);
  }
  const payment = z.coerce.string().pipe(providerPaymentId);
  const chargeback = z.object({ id: payment, live_mode: z.literal(config.live),
    payments: z.array(z.union([payment,z.object({ id: payment }).transform(value=>value.id)])).min(1).max(10),
    date_last_updated: z.iso.datetime({offset:true}),
  }).safeParse(await providerJson(config,'/v1/chargebacks/'+id,signal,{headers:{'X-Caller-Id':String(config.merchant)}}));
  if (!chargeback.success || chargeback.data.id!==id) throw new Error('El contracargo no pudo verificarse.');
  const verified=await Promise.all(chargeback.data.payments.map(async paymentId=>parseGuestPayment(
    await providerJson(config,'/v1/payments/'+paymentId,signal),config.merchant,undefined,paymentId,config.live)));
  for (const value of verified) {
    if(value) await recordPayment(config,{...value,status:'charged_back',date_last_updated:chargeback.data.date_last_updated});
  }
  return verified.some(Boolean);
}

async function closeReservation(context: GuestContext) {
  const { data, error } = await createAdminClient().rpc('guest_close_mp_reservation', {
    p_operation: context.operation, p_junta: context.junta, p_merchant: context.merchant,
    p_preference: context.preference ?? null,
  });
  if (error) throw new Error('No pudimos cerrar la reserva vencida.');
  return data === true;
}

async function reconcileGuestProvider(config: MercadoPago, context: GuestContext, signal: AbortSignal, known: string[] = []): Promise<Outcome> {
  const now = Date.now();
  const expires = Date.parse(context.expiresAt);
  if (context.state === 'pending' && context.attempt === 0) {
    return expires <= now && await closeReservation(context) ? 'verified' : 'waiting';
  }

  const reference = guestPaymentReference(context.operation);
  const params = new URLSearchParams({ external_reference: reference, sort: 'date_created', criteria: 'desc', limit: '10' });
  const search = now - Date.parse(context.createdAt) < 85 * day
    ? paymentSearch.safeParse(await providerJson(config, '/v1/payments/search?' + params, signal))
    : null;
  if (search && !search.success) return 'invalid_response';
  // Historic payment IDs stay useful after the provider's search window closes.
  const discovered = search?.data?.results.map(({ id }) => id) ?? [];
  const ids = [...new Set([...known, ...discovered])].slice(0, 10);
  let canRelease = !!search && search.data.paging.total === discovered.length && ids.length === new Set([...known,...discovered]).size;
  let unverified = !canRelease && !!search;
  for (let index = 0; index < ids.length; index += 3) {
    const payments = await Promise.all(ids.slice(index,index+3).map(async id => ({
      id, raw: await providerJson(config, '/v1/payments/' + id, signal),
    })));
    for (const { id, raw } of payments) {
      const verified = parseGuestPayment(raw, config.merchant, context.operation, id, config.live);
      if (!verified || verified.transaction_amount !== Number(context.amount)) {
        canRelease = false;
        unverified = true;
        continue;
      }
      if (!await recordPayment(config, verified)) {
        return 'provider_exception';
      }
      if (!['cancelled','canceled','rejected'].includes(verified.status)) canRelease = false;
    }
  }
  if (unverified) return 'invalid_response';
  if (expires <= now && context.state === 'preference_created') {
    if (canRelease) {
      const matches = await findPreferences(config,context.operation,signal);
      if (!matches) return 'invalid_response';
      const allExpired = matches.length > 0 && matches.every(({ expiration_date_to }) => Date.parse(expiration_date_to) <= now) &&
        (!context.preference || matches.some(({ id }) => id === context.preference));
      // A response lost before persistence cannot have returned a redirect URL from this application.
      const absentAfterGrace = !context.preference && !matches.length && now >= expires + 30 * 60_000;
      if ((allExpired || absentAfterGrace) && await closeReservation(context)) return 'verified';
    }
    if (!ids.length && now > expires + day) return 'provider_exception';
  }
  return ids.length || context.state === 'rejected' || context.state === 'refunded' ? 'verified' : 'waiting';
}

export async function reconcileGuestFromBrowser(portal: Portal, scope: ReceiptScope) {
  const context = await getContext(scope);
  if (!context || !matchesContext(context, portal)) return;
  const config = await merchantConfig(portal);
  if (!config) return;
  return reconcileGuestProvider(config,context,AbortSignal.timeout(16_000));
}

export async function reconcileGuestQueue() {
  const sandbox=sandboxEnvironment();
  const live=liveEnvironment();
  const enabled=!!live||!!(sandbox&&await guestOnlinePortal(sandbox.slug,false,'mp_sandbox'));
  const totals = { enabled, checked: 0, verified: 0, waiting: 0, issues: 0, leaseLost: 0 };
  // In RC1 a missing sandbox setup must never trigger requests toward any merchant.
  if (process.env.JUNTAPP_DEPLOYMENT_ENV!=='staging'&&!live) return totals;
  const client = createAdminClient();
  const { data, error } = await client.rpc('guest_claim_reconciliation', { p_limit: 6 });
  if (error) throw new Error('No fue posible reservar los lotes de conciliación de invitados.');
  const deadline = AbortSignal.timeout(25_000);
  const jobs = (data ?? []) as Job[];
  for (let start = 0; start < jobs.length; start += 3) {
    await Promise.all(jobs.slice(start,start+3).map(async job => {
      let outcome: Outcome = 'timeout';
      if (!deadline.aborted) {
        try {
          const portal = await guestOnlinePortal(job.slug,false,job.provider);
          const config = portal && matchesContext(job,portal) ? await merchantConfig(portal) : null;
          outcome = config
            ? await reconcileGuestProvider(config,job,AbortSignal.any([deadline,AbortSignal.timeout(15_000)]),job.knownPayments)
            : 'credential_unavailable';
        } catch { outcome = deadline.aborted ? 'timeout' : 'provider_error'; }
      }
      const completed = await client.rpc('guest_finish_reconciliation', {
        p_operation: job.operation,p_lease: job.lease,p_outcome: outcome,
      });
      if (completed.error || completed.data !== true) { totals.leaseLost++; return; }
      totals.checked++;
      if (outcome === 'verified') totals.verified++;
      else if (outcome === 'waiting') totals.waiting++;
      else totals.issues++;
    }));
  }
  return totals;
}
