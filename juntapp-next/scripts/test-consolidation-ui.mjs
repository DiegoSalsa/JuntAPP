import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { createClient } from '@supabase/supabase-js';

assert.equal(process.env.JUNTAPP_LOCAL_ONLY, '1');
const app = new URL(process.env.NEXT_PUBLIC_APP_URL);
const api = new URL(process.env.API_URL);
assert.equal(app.hostname, '127.0.0.1');
assert.equal(api.hostname, '127.0.0.1');
const fixture = JSON.parse(await readFile(process.env.JUNTAPP_DEMO_FIXTURE, 'utf8'));
const { org, email } = fixture;
const root = app.origin + '/gestion/' + org.junta_id;
const password = process.env.JUNTAPP_DEMO_PASSWORD;
const publicKey = process.env.PUBLISHABLE_KEY || process.env.ANON_KEY;
const output = resolve(process.env.JUNTAPP_DEMO_ARTIFACTS || '.test-artifacts/juntapp-permissions');
await mkdir(output, { recursive: true });
const browser = await chromium.launch();
const president = createClient(api.href, publicKey, { auth: { persistSession: false } });
const secretary = createClient(api.href, publicKey, { auth: { persistSession: false } });

async function ok(result) {
  assert.equal(result.error, null, result.error?.message);
  return result.data;
}

async function signIn(page, emailAddress) {
  await page.goto(app.origin + '/login?destino=gestion');
  await page.locator('#email').fill(emailAddress);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
  await page.waitForURL('**/gestion/' + org.junta_id);
}

try {
  await ok(await president.auth.signInWithPassword({ email: org.email, password }));
  const clerk = await ok(await secretary.auth.signInWithPassword({ email: email.secretary, password }));
  const { user } = clerk;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'es-CL' });
  const page = await context.newPage();
  const secretaryPage = await browser.newPage();
  await signIn(page, org.email);
  await signIn(secretaryPage, email.secretary);
  await page.goto(root + '?s=directiva');
  await page.getByRole('heading', { name: 'Accesos actuales' }).waitFor();
  await page.locator('select[name=account]').selectOption(user.id);
  await page.getByLabel('Personalizar permisos del cargo').check();
  await page.getByRole('checkbox', { name: 'Ver cuotas y caja' }).check();
  await page.getByRole('checkbox', { name: 'Registrar pagos' }).check();
  await page.screenshot({ path: resolve(output, 'directiva-permisos-1440.png'), fullPage: true });
  await page.getByRole('button', { name: 'Guardar cargo y permisos' }).click();
  await page.getByRole('status').getByText('Cargo actualizado.').waitFor();

  const cap = async (capability) => await ok(await secretary.rpc('junta_can', { p_junta: org.junta_id, p_capability: capability }));
  assert.equal(await cap('finance.manual'), true);
  assert.equal(await cap('finance.reverse'), false);
  assert.equal(await cap('community.publish'), false);
  const post = () => secretaryPage.request.post(app.origin + '/api/announcements', {
    data: { title: 'Comunicado sintético de prueba', content: 'Revisión aislada del acceso de anuncios.', category: 'general' },
  });
  assert.equal((await post()).status(), 403);
  const publicExport = await secretaryPage.request.get(app.origin + '/api/gestion/export?junta=' + org.junta_id);
  assert.equal(publicExport.status(), 403);
  const forbidden = await secretary.storage.from('portal-docs').upload(
    org.junta_id + '/00000000-0000-4000-8000-000000000111.pdf', Buffer.from('%PDF-1.4\nsynthetic'), { contentType: 'application/pdf' },
  );
  assert.ok(forbidden.error, 'Direct access to restricted Storage unexpectedly succeeded');

  await ok(await president.rpc('change_junta_mandate', { p_junta: org.junta_id, p_account: user.id, p_position: null }));
  assert.deepEqual(await ok(await secretary.rpc('my_junta_mandates')), []);
  assert.equal(await cap('finance.manual'), false);
  assert.equal((await post()).status(), 403);
  const board = await secretaryPage.request.patch(app.origin+'/api/members/'+user.id+'/board-role', { data: { boardPosition:'dirigente' } });
  assert.equal(board.status(), 403);
  await ok(await president.rpc('change_junta_mandate', { p_junta: org.junta_id, p_account: user.id, p_position: 'secretario' }));
  assert.equal(await cap('community.publish'), true);

  await page.goto(root + '?s=cuotas&vista=caja');
  await page.getByText('Registrar ingreso o egreso', { exact: true }).click();
  await page.getByLabel('Monto en pesos').fill('1200');
  await page.locator('input[name=date]').fill(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date()));
  const title = 'Aporte sintético ' + Date.now();
  await page.getByLabel('Concepto', { exact: true }).fill(title);
  await page.getByRole('button', { name: 'Registrar movimiento' }).click();
  await page.getByRole('status').getByText('Movimiento registrado en el libro de caja.').waitFor();
  await page.getByRole('cell', { name: title }).waitFor();
  await page.screenshot({ path: resolve(output, 'tesoreria-caja-1440.png'), fullPage: true });

  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const section of ['socios', 'domicilios', 'cuotas', 'directiva', 'portal']) {
      await page.goto(root + '?s=' + section);
      await page.getByRole('heading', {level:1}).waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), section + ' desborda en ' + width);
      if (width === 390 || width === 1440) await page.screenshot({ path: resolve(output, 'panel-' + section + '-' + width + '.png') });
    }
  }
  await page.goto(app.origin + '/junta/' + org.place + '-demo');
  await page.screenshot({ path: resolve(output, 'portal-1440.png') });
} finally {
  await browser.close();
}
console.log('JUNTAPP_PERMISSION_UI=PASSED roles, delegación, sesión anterior, API, RPC, Storage y cinco anchos.');
