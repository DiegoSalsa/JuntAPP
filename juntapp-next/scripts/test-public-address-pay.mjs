import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium, webkit, devices } from 'playwright-core';
import { createClient } from '@supabase/supabase-js';

assert.equal(process.env.JUNTAPP_LOCAL_ONLY, '1');
const api = new URL(process.env.API_URL);
const app = new URL(process.env.NEXT_PUBLIC_APP_URL);
assert.equal(api.hostname, '127.0.0.1');
assert.equal(app.hostname, '127.0.0.1');
const fixture = JSON.parse(await readFile(process.env.JUNTAPP_DEMO_FIXTURE, 'utf8'));
const admin = createClient(api.href, process.env.SECRET_KEY || process.env.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const tenant = fixture.org.place + '-demo';
const other = fixture.other.place + '-demo';
const portal = app.origin + '/junta/' + tenant;
const endpoint = app.origin + '/api/cuotas-demo';
const output = resolve(process.env.JUNTAPP_DEMO_ARTIFACTS || '.test-artifacts/address-pay');
await mkdir(output, { recursive: true });
const number = (Date.now() % 80_000) + 1000;

async function newHome(number) {
  const address = 'Calle Pruebas de Cuotas ' + number;
  const inserted = await admin.from('households').insert({
    junta_id: fixture.org.junta_id, address, normalized_address: address.toLowerCase(),
  }).select('id').single();
  assert.equal(inserted.error, null, inserted.error?.message);
  return { address, id: inserted.data.id };
}

async function browse(browser, options, home, screenshot) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const post = (operation, data, slug = tenant) => context.request.post(endpoint, {
    headers: { origin: app.origin }, data: { operation, slug, ...data },
  });
  const number = home.address.split(' ').at(-1);
  const lookup = 'Pruebas ' + number;
  const cross = await post('search', { query: lookup }, other);
  assert.deepEqual(await cross.json(), { addresses: [] });
  const incomplete = await post('search', { query: 'Pruebas' });
  assert.deepEqual(await incomplete.json(), { addresses: [] });
  const noOrigin = await context.request.post(endpoint, { data: { operation: 'search', slug: tenant, query: lookup } });
  assert.equal(noOrigin.status(), 404);

  await page.goto(portal);
  await page.locator('.site-hero-actions').getByRole('link', { name: 'Pagar cuota', exact: true }).click();
  await page.getByLabel('Calle y número').fill(lookup);
  await page.getByRole('button', { name: home.address, exact: true }).click();
  await page.getByRole('heading', { name: home.address, exact: true }).waitFor();
  assert.equal(await page.getByRole('img', { name: 'JuntAPP', exact: true }).getAttribute('src'), '/brand/logo-horizontal.svg');
  const calendar = await (await context.request.get(endpoint + '?slug=' + tenant)).json();
  assert.deepEqual(Object.keys(calendar).sort(), ['address', 'currentPeriod', 'firstPeriod', 'lastPeriod', 'mode']);
  assert.ok((await context.cookies()).some((entry) => entry.name === 'juntapp_demo_pago' && entry.httpOnly && entry.sameSite === 'Strict'));
  await page.getByRole('button', { name: 'Ver monto' }).click();
  await page.getByRole('button', { name: 'Continuar al pago de prueba' }).click();
  const confirm = page.getByRole('button', { name: 'Confirmar con el proveedor simulado' });
  await confirm.waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

  if (screenshot) await page.screenshot({ path: resolve(output, 'pago-pendiente.png'), fullPage: true });
  await confirm.click();
  await page.getByRole('heading', { name: 'Comprobante de prueba' }).waitFor();
  await page.reload();
  await page.getByRole('heading', { name: 'Comprobante de prueba' }).waitFor();
  const file=await page.getByRole('link',{name:'Descargar comprobante'}).getAttribute('href');
  const download=await context.request.get(app.origin+file);
  assert.equal(download.status(),200);
  assert.equal(download.headers()['content-type'],'application/pdf');
  assert.match(download.headers()['content-disposition'],/^attachment; filename="comprobante-juntapp-[\da-f-]+\.pdf"$/);
  const pdf=await download.body();
  assert.equal(pdf.subarray(0,8).toString('ascii'),'%PDF-1.7');
  assert.match(download.headers()['cache-control'],/no-store/);
  if(screenshot) await writeFile(resolve(output,'comprobante-invitado.pdf'),pdf);
  await page.getByRole('button',{name:'Obtener enlace privado'}).click();
  const link=page.getByRole('textbox',{name:/Enlace privado de este comprobante/});
  await link.waitFor();
  const recoveryURL=new URL(await link.inputValue());
  const privateToken=new URLSearchParams(recoveryURL.hash.slice(1)).get('comprobante');
  assert.match(privateToken,/^[a-zA-Z0-9_-]{43}$/);
  const anonymous=await browser.newContext();
  assert.equal((await anonymous.request.get(app.origin+file)).status(),404);
  const recover=(slug)=>anonymous.request.post(endpoint+'/comprobante',{headers:{origin:app.origin},
    data:{action:'recover',slug,token:privateToken}});
  assert.equal((await recover(other)).status(),404);
  const recoveredFile=await recover(tenant);
  assert.equal(recoveredFile.status(),200);
  assert.deepEqual(await recoveredFile.body(),pdf);
  const linkPage=await anonymous.newPage();
  await linkPage.goto(recoveryURL.href);
  await linkPage.getByRole('heading',{name:'Recuperar comprobante'}).waitFor();
  assert.equal(new URL(linkPage.url()).hash,'');
  await anonymous.close();
  await page.screenshot({ path: resolve(output, screenshot ? 'pago-comprobante.png' : 'pago-movil-390.png'), fullPage: true });

  const dues = await admin.from('member_dues').select('status,profile_id,payment_batch_id').eq('household_id', home.id);
  assert.equal(dues.error, null, dues.error?.message);
  assert.equal(dues.data.length, 1);
  assert.equal(dues.data[0].status, 'paid');
  assert.equal(dues.data[0].profile_id, null);
  const receipts = await admin.from('due_provider_receipts').select('state,transaction_id').eq('batch_id', dues.data[0].payment_batch_id);
  assert.equal(receipts.error, null, receipts.error?.message);
  assert.equal(receipts.data.length, 1);
  assert.equal(receipts.data[0].state, 'applied');
  assert.ok(receipts.data[0].transaction_id);
  // A new browser context retains persistent cookies but has no tab storage.
  const persisted = await context.storageState();
  await context.close();
  const returned = await browser.newContext({ ...options, storageState:persisted });
  const recovered = await returned.newPage();
  await recovered.goto(portal+'/pagar');
  await recovered.getByRole('heading',{name:'Comprobante de prueba'}).waitFor();
  await recovered.getByRole('button',{name:'Pagar otro domicilio'}).click();
  await recovered.getByLabel('Calle y número').waitFor();
  await returned.close();
}

for (const [engine, options, suffix] of [
  [chromium, { viewport: { width: 1440, height: 900 }, locale: 'es-CL' }, 0],
  [webkit, { ...devices['iPhone 13'], locale: 'es-CL' }, 1],
]) {
  const browser = await engine.launch();
  try { await browse(browser, options, await newHome(number + suffix), suffix === 0); }
  finally { await browser.close(); }
}
console.log('PUBLIC_GUEST_CHECKOUT=PASSED Chromium y WebKit, dirección exacta, sin cuenta, pago simulado acreditado, recibo y caja.');
