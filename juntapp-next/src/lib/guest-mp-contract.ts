import { createHmac,timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

export const providerPaymentId = z.string().regex(/^\d{1,24}$/);

export function verifiedGuestDelivery(secret: string, id: string | null, requestId: string | null, signature: string | null, now = Date.now()) {
  if (!providerPaymentId.safeParse(id).success || !requestId || requestId.length>128 || !signature || signature.length>300) return false;
  const parts=signature.split(',').map(part=>part.trim().split('='));
  if (parts.filter(([key])=>key==='ts').length!==1 || parts.filter(([key])=>key==='v1').length!==1) return false;
  const {ts,v1}=Object.fromEntries(parts);
  if (!/^\d{10}(?:\d{3})?$/.test(ts??'') || !/^[a-f0-9]{64}$/i.test(v1??'')) return false;
  const timestamp=Number(ts)*(ts.length===10?1_000:1);
  if (Math.abs(now-timestamp)>20*60_000) return false;
  const expected=createHmac('sha256',secret).update('id:'+id+';request-id:'+requestId+';ts:'+ts+';').digest();
  return timingSafeEqual(expected,Buffer.from(v1,'hex'));
}
const guestReferencePrefix = 'juntapp-guest-';
export const guestPaymentReference = (operation: string) => guestReferencePrefix + operation;

const identifier = z.union([z.number().int().positive().max(Number.MAX_SAFE_INTEGER), providerPaymentId])
  .transform(String);
const payment = z.object({
  id: identifier, collector_id: identifier, live_mode: z.boolean(),
  currency_id: z.literal('CLP'), transaction_amount: z.number().int().positive(),
  external_reference: z.string(), status: z.string().min(1).max(40),
  date_approved: z.iso.datetime({ offset: true }).nullish(),
  date_last_updated: z.iso.datetime({ offset: true }).nullish(),
  transaction_amount_refunded: z.number().int().nonnegative().optional().default(0),
});

export function parseGuestPayment(value: unknown, merchant: number, expectedOperation?: string, expectedId?: string, live = false) {
  const decoded = payment.safeParse(value);
  if (!decoded.success) return null;
  const data = decoded.data;
  const reference = z.uuid().safeParse(data.external_reference.startsWith(guestReferencePrefix)
    ? data.external_reference.slice(guestReferencePrefix.length) : '');
  if (!reference.success || data.collector_id !== String(merchant) || data.live_mode !== live || (live && !data.date_last_updated) ||
      (expectedId && data.id !== expectedId) || (expectedOperation && reference.data !== expectedOperation) ||
      data.transaction_amount_refunded > data.transaction_amount ||
      (['approved', 'refunded'].includes(data.status) && !data.date_approved)) return null;
  return { ...data, operation: reference.data };
}

export function parseGuestPreferences(value: unknown, merchant: number, operation: string, live = false) {
  const search = z.object({
    total: z.number().int().nonnegative(),
    elements: z.array(z.object({
      id: z.string().min(1).max(140), collector_id: identifier, live_mode: z.literal(live),
      external_reference: z.literal(guestPaymentReference(operation)), expires: z.literal(true),
      expiration_date_to: z.iso.datetime({ offset: true }),
    })).max(10),
  }).safeParse(value);
  if (!search.success || search.data.total !== search.data.elements.length ||
      search.data.elements.some(({ collector_id }) => collector_id !== String(merchant))) return null;
  return search.data.elements;
}

export function checkoutPreference({ amount, operation, slug, origin, createdAt, expiresAt, live = false }: {
  amount: number; operation: string; slug: string; origin: string; createdAt: string; expiresAt: string; live?: boolean;
}) {
  const callback = new URL('/junta/' + encodeURIComponent(slug) + '/pagar', origin);
  callback.searchParams.set('operacion', operation);
  const notification = new URL('/api/webhooks/mercadopago-invitado', origin);
  if (live) notification.search = new URLSearchParams({ mode: 'live', junta: slug }).toString();
  return {
    items: [{ id: 'cuotas-vecinales', title: 'Cuotas vecinales', quantity: 1, currency_id: 'CLP', unit_price: amount }],
    external_reference: guestPaymentReference(operation),
    back_urls: { success: callback.href, pending: callback.href, failure: callback.href },
    auto_return: 'approved',
    notification_url: notification.href,
    expires: true,
    expiration_date_from: new Date(createdAt).toISOString(),
    expiration_date_to: new Date(expiresAt).toISOString(),
  };
}

export function approvedCheckoutUrl(value: string, live = false) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      (['www.mercadopago.cl', 'www.mercadopago.com'].includes(url.hostname) || (!live && url.hostname === 'sandbox.mercadopago.com'));
  } catch { return false; }
}
