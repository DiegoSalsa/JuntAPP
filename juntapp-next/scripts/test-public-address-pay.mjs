import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, webkit, devices } from 'playwright-core';
import { createClient } from '@supabase/supabase-js';

assert.equal(process.env.JUNTAPP_LOCAL_ONLY,'1');
const api = new URL(process.env.API_URL);
const app = new URL(process.env.NEXT_PUBLIC_APP_URL);
assert.equal(api.hostname,'127.0.0.1');
assert.equal(app.hostname,'127.0.0.1');
const fixture = JSON.parse(await readFile(process.env.JUNTAPP_DEMO_FIXTURE,'utf8'));
const auth = {auth:{persistSession:false,autoRefreshToken:false}};
const admin = createClient(api.href,process.env.SECRET_KEY||process.env.SERVICE_ROLE_KEY,auth);
const anonymous = createClient(api.href,process.env.PUBLISHABLE_KEY||process.env.ANON_KEY,auth);
const tenant = fixture.org.place+'-demo';
const other = fixture.other.place+'-demo';
const portal = app.origin+'/junta/'+tenant;
const payment = portal+'/pagar';
const address = 'Pasaje Los Arrayanes 72';

async function ledger() {
  const {data,error} = await admin.from('transactions').select('id,amount,source,net_amount').eq('junta_id',fixture.org.junta_id).order('id');
  assert.equal(error,null,error?.message);
  return data;
}
async function balances() {
  const {data,error} = await admin.from('member_dues').select('id,period,status,amount,payment_source')
    .eq('household_id',fixture.org.household_id).order('period');
  assert.equal(error,null,error?.message);
  return data;
}
const previousLedger = await ledger();
const previousBalances = await balances();

assert.ok((await anonymous.rpc('search_pay_addresses',{p_slug:tenant,p_query:'Arrayanes'})).error);
assert.ok((await anonymous.rpc('open_pay_address',{p_slug:tenant,p_address:address,p_session:'a'.repeat(64)})).error);

const browser = await chromium.launch();
try {
  const context = await browser.newContext({viewport:{width:1366,height:900},locale:'es-CL'});
  const page = await context.newPage();
  const post = (operation,data) => context.request.post(app.origin+'/api/cuotas-demo',{
    headers:{origin:app.origin},data:{operation,...data},
  });

  const otherSearch = await post('search',{slug:other,query:'Arrayanes 72'});
  assert.ok(otherSearch.ok());
  assert.deepEqual(await otherSearch.json(),{addresses:[]});
  assert.equal((await post('address',{slug:other,address})).status(),404);
  const search = await post('search',{slug:tenant,query:'72 Arrayánes'});
  assert.ok(search.ok());
  assert.deepEqual(await search.json(),{addresses:[address]});
  const guesses = await post('search',{slug:tenant,query:'Ficticia'});
  assert.ok(guesses.ok());
  assert.ok((await guesses.json()).addresses.length<=8);

  await page.goto(portal);
  await page.locator('.site-hero-actions').getByRole('link',{name:'Pagar cuota',exact:true}).click();
  await page.waitForURL(payment);
  await page.getByRole('heading',{name:'Elige tu domicilio'}).waitFor();
  assert.equal(await page.getByRole('img',{name:'JuntAPP',exact:true}).getAttribute('src'),'/brand/logo-horizontal.svg');
  await page.getByLabel('Calle y número').fill('72 Arrayanes');
  await page.getByRole('button',{name:address,exact:true}).click();
  await page.getByRole('heading',{name:address,exact:true}).waitFor();
  assert.ok((await context.cookies()).some(item=>item.name==='juntapp_demo_pago'&&item.httpOnly&&item.path==='/api/cuotas-demo'));
  assert.equal((await context.request.get(app.origin+'/api/cuotas-demo?slug='+other)).status(),404);
  assert.equal(page.url(),payment);
  await page.getByRole('button',{name:'Simular pago',exact:true}).click();
  await page.getByRole('status').getByText(/Simulación completada/).waitFor();
  await page.getByRole('button',{name:'Cambiar domicilio'}).click();
  await page.getByLabel('Calle y número').waitFor();

  // The pilot fixture contains this operationally paid residence after the treasury rehearsal.
  const verifiedHome = await admin.from('households').select('id').eq('junta_id',fixture.org.junta_id)
    .eq('address','Calle Ficticia 01 101').maybeSingle();
  assert.equal(verifiedHome.error,null);
  if (verifiedHome.data) {
    const current = new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',timeZone:'America/Santiago'}).format(new Date())+'-01';
    const paid = await admin.from('member_dues').select('status').eq('household_id',verifiedHome.data.id).eq('period',current).maybeSingle();
    if (paid.data?.status==='paid') {
      await page.getByLabel('Calle y número').fill('Ficticia 01 101');
      await page.getByRole('button',{name:'Calle Ficticia 01 101',exact:true}).click();
      await page.getByText('La cuota del mes ya está pagada.',{exact:true}).waitFor();
      const {periods,address:chosen} = await (await context.request.get(app.origin+'/api/cuotas-demo?slug='+tenant)).json();
      assert.equal(chosen,'Calle Ficticia 01 101');
      assert.ok(periods.every(item=>item.period!==current));
    }
  }

  const oldQr = await browser.newPage();
  await oldQr.goto(payment+'#'+fixture.tokens.pending.revoked);
  await oldQr.getByRole('button',{name:'Consultar cuotas'}).click();
  await oldQr.getByRole('alert').getByText(/enlace vigente/).waitFor();
  await oldQr.goto(payment+'#'+fixture.tokens.current.valid);
  await oldQr.getByRole('button',{name:'Consultar cuotas'}).click();
  await oldQr.getByText('Período actual',{exact:true}).waitFor();
  assert.equal(new URL(oldQr.url()).hash,'');
  await oldQr.getByRole('button',{name:'Simular pago',exact:true}).click();
  await oldQr.getByRole('status').getByText(/Simulación completada/).waitFor();

  console.log('PUBLIC_PAY_CHROMIUM=PASSED portal público, búsqueda por dirección, aislamiento, simulación sin código y compatibilidad QR.');
} finally {
  await browser.close();
}

const mobile = await webkit.launch();
try {
  const page = await mobile.newPage({...devices['iPhone 13'],locale:'es-CL'});
  await page.goto(portal);
  await page.locator('.site-hero-actions').getByRole('link',{name:'Pagar cuota',exact:true}).click();
  await page.waitForURL(payment);
  await page.getByLabel('Calle y número').fill('Arrayanes 72');
  await page.getByRole('button',{name:address,exact:true}).click();
  await page.getByRole('heading',{name:address,exact:true}).waitFor();
  await page.getByRole('button',{name:'Simular pago',exact:true}).click();
  await page.getByRole('status').getByText(/Simulación completada/).waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  console.log('PUBLIC_PAY_WEBKIT=PASSED pago por dirección desde iPhone emulado.');
} finally {
  await mobile.close();
}

assert.deepEqual(await ledger(),previousLedger);
assert.deepEqual(await balances(),previousBalances);
console.log('PUBLIC_PAY_LEDGER=PASSED la simulación no modifica cuotas ni caja.');
