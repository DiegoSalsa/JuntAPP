import { z } from 'zod';

export const providerPaymentId = z.string().regex(/^\d{1,24}$/);
const guestReferencePrefix = 'juntapp-guest-';
export const guestPaymentReference = (operation: string) => guestReferencePrefix + operation;

const identifier = z.union([z.number().int().positive().max(Number.MAX_SAFE_INTEGER), providerPaymentId])
  .transform(String);
const payment = z.object({
  id: identifier, collector_id: identifier, live_mode: z.literal(false),
  currency_id: z.literal('CLP'), transaction_amount: z.number().int().positive(),
  external_reference: z.string(), status: z.string().min(1).max(40),
  date_approved: z.iso.datetime({ offset: true }).nullish(),
  transaction_amount_refunded: z.number().int().nonnegative().optional().default(0),
});

export function parseGuestPayment(value: unknown, merchant: number, expectedOperation?: string, expectedId?: string) {
  const decoded = payment.safeParse(value);
  if (!decoded.success) return null;
  const data = decoded.data;
  const reference = z.uuid().safeParse(data.external_reference.startsWith(guestReferencePrefix)
    ? data.external_reference.slice(guestReferencePrefix.length) : '');
  if (!reference.success || data.collector_id !== String(merchant) ||
      (expectedId && data.id !== expectedId) || (expectedOperation && reference.data !== expectedOperation) ||
      data.transaction_amount_refunded > data.transaction_amount ||
      (['approved', 'refunded'].includes(data.status) && !data.date_approved)) return null;
  return { ...data, operation: reference.data };
}

export function parseGuestPreferences(value: unknown, merchant: number, operation: string) {
  const search = z.object({
    total: z.number().int().nonnegative(),
    elements: z.array(z.object({
      id: z.string().min(1).max(140), collector_id: identifier, live_mode: z.literal(false),
      external_reference: z.literal(guestPaymentReference(operation)), expires: z.literal(true),
      expiration_date_to: z.iso.datetime({ offset: true }),
    })).max(10),
  }).safeParse(value);
  if (!search.success || search.data.total !== search.data.elements.length ||
      search.data.elements.some(({ collector_id }) => collector_id !== String(merchant))) return null;
  return search.data.elements;
}

export function checkoutPreference({ amount, operation, slug, origin, createdAt, expiresAt }: {
  amount: number; operation: string; slug: string; origin: string; createdAt: string; expiresAt: string;
}) {
  const callback = new URL('/junta/' + encodeURIComponent(slug) + '/pagar', origin);
  callback.searchParams.set('operacion', operation);
  return {
    items: [{ id: 'cuotas-vecinales', title: 'Cuotas vecinales', quantity: 1, currency_id: 'CLP', unit_price: amount }],
    external_reference: guestPaymentReference(operation),
    back_urls: { success: callback.href, pending: callback.href, failure: callback.href },
    auto_return: 'approved',
    notification_url: new URL('/api/webhooks/mercadopago-invitado', origin).href,
    expires: true,
    expiration_date_from: new Date(createdAt).toISOString(),
    expiration_date_to: new Date(expiresAt).toISOString(),
  };
}

export function approvedCheckoutUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      ['www.mercadopago.cl', 'www.mercadopago.com', 'sandbox.mercadopago.com'].includes(url.hostname);
  } catch { return false; }
}
