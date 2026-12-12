const { NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
const sellerToken = process.env.MERCADOPAGO_RECONCILIATION_TOKEN;
if (!NEXT_PUBLIC_SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !sellerToken) {
  throw new Error('Configura la URL y la clave de servicio de Supabase y el token del comercio en el entorno.');
}

const database = new URL(NEXT_PUBLIC_SUPABASE_URL);
const provider = new URL('https://api.mercadopago.com');
const databaseHeaders = { apikey: SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}` };
const providerHeaders = { authorization: `Bearer ${sellerToken}` };

async function get(base, pathname, headers) {
  const response = await fetch(new URL(pathname, base), {
    method: 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(12_000),
  });
  return { status: response.status, data: response.ok ? await response.json() : null };
}

async function table(name, columns, order) {
  const rows = [];
  for (let offset = 0; ; offset += 100) {
    const params = new URLSearchParams({ select: columns, order, offset: String(offset), limit: '100' });
    const result = await get(database, `/rest/v1/${name}?${params}`, databaseHeaders);
    if (!Array.isArray(result.data)) throw new Error(`No fue posible leer ${name} (HTTP ${result.status}).`);
    rows.push(...result.data);
    if (result.data.length < 100) return rows;
  }
}

const [accounts, batches, receipts, merchant] = await Promise.all([
  table('mercadopago_junta_accounts', 'junta_id,mercadopago_user_id', 'junta_id'),
  table('due_payment_batches', 'id,junta_id,household_id,status,payment_source,total_amount,mercadopago_preference_id,mercadopago_payment_id', 'id'),
  table('due_provider_receipts', 'junta_id,household_id,batch_id,due_id,provider_payment_id,amount,state,refund_transaction_id', 'junta_id,provider_payment_id'),
  get(provider, '/users/me', providerHeaders),
]);
const merchantId = String(merchant.data?.id ?? '');
const authorizedJuntas = new Set(accounts.filter((account) => String(account.mercadopago_user_id) === merchantId).map((account) => account.junta_id));
const report = { localBatches: batches.length, localReceipts: receipts.length, merchantHttp: merchant.status,
  ownershipMatched: authorizedJuntas.size === 1, coveredBatches: 0, coveredReceipts: 0, batches: [], receipts: [] };

if (!report.ownershipMatched) {
  report.blocked = 'El token no acredita la titularidad de la conexión registrada.';
  console.log(JSON.stringify(report, null, 2));
  process.exit(1);
}

const providerPayments = new Map();
function loadPayment(id) {
  if (!providerPayments.has(id)) providerPayments.set(id, get(provider, `/v1/payments/${encodeURIComponent(id)}`, providerHeaders));
  return providerPayments.get(id);
}

function matchesPayment(payment, amount) {
  return String(payment?.collector_id ?? payment?.collector?.id) === merchantId
    && payment?.currency_id === 'CLP' && Number(payment.transaction_amount) === Number(amount);
}

for (const receipt of receipts) {
  const entry = { reference: String(receipt.provider_payment_id).slice(-6), localState: receipt.state };
  if (!authorizedJuntas.has(receipt.junta_id)) {
    report.receipts.push({ ...entry, state: 'comercio_sin_verificar' });
    continue;
  }
  const payment = await loadPayment(receipt.provider_payment_id);
  const expected = receipt.state === 'refunded' ? 'refunded' : 'approved';
  const refundLinked = receipt.state !== 'refunded' || Boolean(receipt.refund_transaction_id);
  const referenceType = receipt.batch_id ? 'juntapp-due-batch' : 'juntapp-due';
  const reference = `${referenceType}:${receipt.batch_id ?? receipt.due_id}:${receipt.junta_id}:${receipt.household_id}`;
  const valid = receipt.state !== 'unapplied' && matchesPayment(payment.data, receipt.amount)
    && payment.data.status === expected && payment.data.external_reference === reference && refundLinked;
  if (payment.status === 200) report.coveredReceipts++;
  report.receipts.push({ ...entry, providerHttp: payment.status, providerState: payment.data?.status ?? null,
    state: valid ? 'coincide' : 'revisar' });
}

for (const batch of batches) {
  const entry = { folio: batch.id.slice(0, 8), localState: batch.status };
  if (batch.payment_source === 'manual' || !authorizedJuntas.has(batch.junta_id)) {
    report.batches.push({ ...entry, state: batch.payment_source === 'manual' ? 'pago_manual' : 'comercio_sin_verificar' });
    continue;
  }
  const reference = `juntapp-due-batch:${batch.id}:${batch.junta_id}:${batch.household_id}`;
  const search = new URLSearchParams({ external_reference: reference });
  const result = await get(provider, `/v1/payments/search?${search}`, providerHeaders);
  const preference = batch.mercadopago_preference_id
    ? await get(provider, `/checkout/preferences/${encodeURIComponent(batch.mercadopago_preference_id)}`, providerHeaders)
    : null;
  const payment = batch.mercadopago_payment_id ? await loadPayment(batch.mercadopago_payment_id) : null;
  const found = result.data?.results ?? [];
  const states = found.map(({ status }) => status).sort();
  const preferenceMatches = !preference || (preference.status === 200 && preference.data.external_reference === reference);
  const prefExpired = preference?.data?.expiration_date_to ? Date.parse(preference.data.expiration_date_to) < Date.now() : null;
  const financiallyClosed = batch.status === 'approved' || batch.status === 'refunded';
  const expectedStatus = batch.status === 'refunded' ? 'refunded' : 'approved';
  const ledgerMatches = financiallyClosed
    ? payment?.status === 200 && matchesPayment(payment.data, batch.total_amount)
      && payment.data.status === expectedStatus && payment.data.external_reference === reference
    : !states.some((status) => ['approved', 'refunded', 'charged_back', 'in_process', 'pending'].includes(status));
  const completeSearch = result.status === 200 && Number(result.data.paging?.total ?? found.length) === found.length;
  const verified = completeSearch && preferenceMatches && ledgerMatches && states.filter((status) => status === 'approved').length <= 1;
  if (result.status === 200 && (!preference || preference.status === 200) && (!payment || payment.status === 200)) report.coveredBatches++;
  report.batches.push({ ...entry, paymentsSearchHttp: result.status, preferenceHttp: preference?.status ?? null,
    preferenceExpired: prefExpired, providerStates: states, state: verified ? 'coincide' : 'revisar' });
}

console.log(JSON.stringify(report, null, 2));
if ([...report.batches, ...report.receipts].some(({ state }) => state === 'revisar' || state === 'comercio_sin_verificar')) process.exitCode = 1;
