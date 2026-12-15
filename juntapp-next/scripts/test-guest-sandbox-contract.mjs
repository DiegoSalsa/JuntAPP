import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { approvedCheckoutUrl, checkoutPreference, guestPaymentReference, parseGuestPayment, parseGuestPreferences, verifiedGuestDelivery } from '../src/lib/guest-mp-contract.ts';

const operation = 'f2c0837d-200c-4b95-b9de-d26aa3df72b8';
const merchant = 815008;
const fixture = {
  id: '100001234', collector_id: merchant, live_mode: false, currency_id: 'CLP',
  transaction_amount: 4500, status: 'approved', external_reference: guestPaymentReference(operation),
  date_approved: '2026-12-14T15:30:00-03:00', transaction_amount_refunded: 0,
};
assert.equal(parseGuestPayment(fixture, merchant, operation, fixture.id)?.operation, operation);
assert.equal(parseGuestPayment({...fixture,status:'in_process',date_approved:null},merchant)?.status,'in_process');
assert.equal(parseGuestPayment({...fixture,status:'refunded',transaction_amount_refunded:4500},merchant)?.status,'refunded');
const live={...fixture,live_mode:true,date_last_updated:'2026-12-14T15:35:00-03:00'};
assert.equal(parseGuestPayment(live,merchant,operation,fixture.id,true)?.live_mode,true);
assert.equal(parseGuestPayment(fixture,merchant,operation,fixture.id,true),null);
assert.equal(parseGuestPayment({...live,date_last_updated:null},merchant,operation,fixture.id,true),null);
const timestamp=Date.parse(live.date_last_updated);
const secret='solo-fixture-mercadopago-webhook';
const request='fixture-id-1';
const hmac=createHmac('sha256',secret).update(`id:${fixture.id};request-id:${request};ts:${timestamp};`).digest('hex');
const signature=`ts=${timestamp},v1=${hmac}`;
assert.equal(verifiedGuestDelivery(secret,fixture.id,request,signature,timestamp),true);
assert.equal(verifiedGuestDelivery(secret,fixture.id,request+'2',signature,timestamp),false);
assert.equal(verifiedGuestDelivery(secret,fixture.id,request,signature,timestamp+21*60_000),false);
assert.equal(verifiedGuestDelivery(secret,fixture.id,request,signature+`,ts=${timestamp}`,timestamp),false);
for (const altered of [
  { live_mode:true }, { collector_id:123 }, { currency_id:'USD' }, { date_approved:null },
  { external_reference:'juntapp-due-batch:'+operation }, { transaction_amount:0.1 },
  { transaction_amount_refunded:4501 }, { id:'other' },
]) assert.equal(parseGuestPayment({...fixture,...altered},merchant,operation,fixture.id),null);
const origin = 'https://pilot.example.invalid';
const checkout = checkoutPreference({ amount: 4500, operation, slug:'junta-demo', origin,
  createdAt:'2026-12-14T15:30:00-03:00', expiresAt:'2026-12-14T16:00:00-03:00' });
assert.equal(checkout.expiration_date_from,'2026-12-14T18:30:00.000Z');
assert.equal(checkout.expiration_date_to,'2026-12-14T19:00:00.000Z');
assert.match(checkout.external_reference,/^[a-zA-Z0-9_-]{1,64}$/);
const preference = { id: '815008-checkout', collector_id: merchant, live_mode: false, expires: true,
  external_reference: checkout.external_reference, expiration_date_to: '2026-12-14T16:00:00-03:00' };
assert.deepEqual(parseGuestPreferences({ total: 1, elements: [preference] }, merchant, operation)?.map(({ id }) => id), [preference.id]);
assert.equal(parseGuestPreferences({ total: 2, elements: [preference] }, merchant, operation), null);
assert.equal(parseGuestPreferences({ total: 1, elements: [{...preference, live_mode: true}] }, merchant, operation), null);
assert.equal(parseGuestPreferences({ total: 1, elements: [{...preference, collector_id: 10}] }, merchant, operation), null);
assert.deepEqual(checkout.items,[{id:'cuotas-vecinales',title:'Cuotas vecinales',quantity:1,currency_id:'CLP',unit_price:4500}]);
assert.ok(Object.values(checkout.back_urls).every(url=>new URL(url).searchParams.get('operacion')===operation));
assert.equal(checkout.notification_url,origin+'/api/webhooks/mercadopago-invitado');
const checkoutLive=checkoutPreference({amount:4500,operation,slug:'junta-demo',origin,createdAt:fixture.date_approved,expiresAt:live.date_last_updated,live:true});
assert.equal(new URL(checkoutLive.notification_url).searchParams.get('junta'),'junta-demo');
assert.equal(new URL(checkoutLive.notification_url).searchParams.get('mode'),'live');
assert.equal('payer' in checkout,false);
assert.equal('metadata' in checkout,false);
assert.equal(approvedCheckoutUrl('https://www.mercadopago.cl/checkout'),true);
assert.equal(approvedCheckoutUrl('https://www.mercadopago.cl.attacker.invalid/checkout'),false);
assert.equal(approvedCheckoutUrl('https://www.mercadopago.cl@otro.invalid'),false);
assert.equal(approvedCheckoutUrl('http://www.mercadopago.cl/checkout'),false);
console.log('GUEST_MP_CONTRACT=PASSED sandbox and live preferences, merchant, mode, timestamps, refund and signed deliveries.');
