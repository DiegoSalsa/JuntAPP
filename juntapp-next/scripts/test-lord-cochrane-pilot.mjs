import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import readWorkbook from 'read-excel-file/node';
import { parseHistory, parseRoster, historyHeader, historyRate, readMonth, rosterHeader, rosterMapping } from '../src/lib/pilot-import.ts';

const fixture = fileURLToPath(new URL('./fixtures/JuntAPP_fixture_sintetico.xlsx',import.meta.url));
const sheets = await readWorkbook(fixture);
const rosterSheet = sheets.find(tab=>tab.sheet==='Hoja1').data;
const monthSheet = sheets.find(tab=>tab.sheet==='CONTROL CUOTAS').data;
const rosterAt = rosterHeader(rosterSheet).index;
const mapping = rosterMapping(rosterSheet[rosterAt]);
assert.deepEqual([mapping.registration_number,mapping.name,mapping.address,mapping.rut],[0,1,6,7]);
const rosterSource = parseRoster(rosterSheet,rosterAt,mapping);
const withSource = parseRoster(rosterSheet,rosterAt,mapping,true);
assert.ok(withSource.some(row=>row.source_fields && Object.keys(row.source_fields).length>=3));
assert.ok(rosterSource.every(row=>!row.source_fields));
assert.ok(withSource.every(row=>!row.joined_on));

const at = historyHeader(monthSheet);
const rate = historyRate(monthSheet,at);
const historical = parseHistory(monthSheet,at,rate);
assert.equal(at,9);
assert.equal(rate,1500);
assert.equal(rosterSource.length,350);
assert.equal(new Set(rosterSource.map(row=>row.address)).size,201);
assert.deepEqual(rosterSource.filter(row=>row.registration_number==='10349').map(row=>row.row),[350,351]);
assert.equal(rosterSource.filter(row=>Boolean(row.joined_on || row.email)).length,0);
assert.deepEqual(historical.problems,[]);
assert.equal(historical.source.length,201);
assert.equal(historical.periods.length,15);
assert.equal(historical.periods.at(0),'2026-10-01');
assert.equal(historical.periods.at(-1),'2027-12-01');
const months = historical.source.flatMap(row=>row.months);
assert.equal(months.filter(month=>month.paid).length,179);
assert.equal(historical.source.reduce((sum,row)=>sum+row.paid_total,0),268500);
assert.equal(historical.source.reduce((sum,row)=>sum+row.residents,0),350);
assert.deepEqual(parseHistory([['Domicilio','Ene 2027','Feb 2027'],['Calle Test 55',null,'☐']],0,1500)
  .source[0].months.map(month=>month.paid),[null,false]);
assert.throws(()=>parseHistory([['Domicilio','Ene 2027','Enero 2027'],['Calle Test 55',null,'☐']],0,1500));
assert.equal(readMonth(new Date('2027-01-01T00:00:00Z')),'2027-01-01');
assert.equal(parseRoster([['Nombre'],[],['Otro nombre']],0,rosterMapping(['Nombre']))[0].row,3);
console.log('PILOT_FIXTURE_UNIT=PASSED socios=350 domicilios=201 meses=15 pagos=179 recaudacion=268500');
if (process.argv.includes('--fixture-only')) process.exit(0);

const { chromium, webkit, devices } = await import('playwright-core');
const { createClient } = await import('@supabase/supabase-js');
assert.equal(process.env.JUNTAPP_LOCAL_ONLY,'1');
const api = new URL(process.env.API_URL);
const origin = new URL(process.env.NEXT_PUBLIC_APP_URL);
assert.equal(api.hostname,'127.0.0.1');
assert.equal(origin.hostname,'127.0.0.1');
const authConfig = {auth:{persistSession:false,autoRefreshToken:false}};
const service = process.env.SECRET_KEY || process.env.SERVICE_ROLE_KEY;
const publicKey = process.env.PUBLISHABLE_KEY || process.env.ANON_KEY;
const password = process.env.JUNTAPP_DEMO_PASSWORD;
const admin = createClient(api.href,service,authConfig);
const anon = createClient(api.href,publicKey,authConfig);
const record = JSON.parse(await readFile(process.env.JUNTAPP_DEMO_FIXTURE,'utf8'));
const {org,other,email} = record;
const root = '/gestion/'+org.junta_id;
const artifacts = resolve(process.env.JUNTAPP_DEMO_ARTIFACTS || '.test-artifacts/juntapp-pilot');
await mkdir(artifacts,{recursive:true});
function ok(result, label) {
  assert.equal(result.error,null,label+': '+result.error?.message);
  return result.data;
}
async function authenticate(account) {
  const client = createClient(api.href,publicKey,authConfig);
  ok(await client.auth.signInWithPassword({email:account,password}),'Auth '+account);
  return client;
}
const president = await authenticate(org.email);
const treasurer = await authenticate(email.treasurer);
const secretary = await authenticate(email.secretary);
const outsider = await authenticate(other.email);
const rosterArgs = {p_junta:org.junta_id,p_source:'JuntAPP_fixture_sintetico.xlsx',p_rows:rosterSource,p_apply:false};
const duesArgs = {p_junta:org.junta_id,p_source:'JuntAPP_fixture_sintetico.xlsx',p_rate:rate,p_rows:historical.source,p_apply:false};

const rosterStart = ok(await admin.from('directory_people').select('id').eq('junta_id',org.junta_id)
  .like('name','Socio de prueba %'),'padrón antes de la vista previa').length;
assert.ok((await anon.rpc('pilot_import_roster',rosterArgs)).error);
assert.ok((await outsider.rpc('pilot_import_roster',rosterArgs)).error);
assert.ok((await treasurer.rpc('pilot_import_roster',rosterArgs)).error);
assert.ok((await secretary.rpc('pilot_import_dues',duesArgs)).error);
assert.ok((await outsider.rpc('pilot_treasury_grid',{
  p_junta:org.junta_id,p_from:'2026-10-01',p_months:15,
})).error);
const dry = ok(await secretary.rpc('pilot_import_roster',rosterArgs),'vista previa socios');
assert.equal(dry.errors,2);
assert.deepEqual(dry.rows.filter(row=>row.status==='error').map(row=>row.row),[350,351]);
assert.equal(ok(await admin.from('directory_people').select('id').eq('junta_id',org.junta_id)
  .like('name','Socio de prueba %'),'padrón después de la vista previa').length,rosterStart);
const invalid = ok(await secretary.rpc('pilot_import_roster',{
  ...rosterArgs,p_rows:[{...rosterSource[0],rut:'99.000.001-9'}],
}),'dígito verificador');
assert.match(invalid.rows[0].errors[0],/RUT inválido/);
const blocked = await secretary.rpc('pilot_import_roster',{...rosterArgs,p_apply:true});
assert.ok(blocked.error,'guardar con duplicados debe fallar sin altas parciales');
assert.equal(ok(await admin.from('directory_people').select('id').eq('junta_id',org.junta_id)
  .like('name','Socio de prueba %'),'padrón tras rechazar el lote').length,rosterStart);

async function login(page, user) {
  await page.goto(origin.origin+'/login?destino=gestion');
  await page.locator('#email').fill(user);
  await page.locator('#password').fill(password);
  await page.getByRole('button',{name:'Ingresar',exact:true}).click();
  await page.waitForURL('**/gestion/'+org.junta_id);
}


const browser = await chromium.launch();
try {
  const page = await browser.newPage({viewport:{width:1440,height:1100}});
  await login(page,org.email);
  await page.goto(origin.origin+root+'?s=importar');
  await page.getByLabel('Planilla Excel o CSV').setInputFiles(fixture);
  await page.getByRole('button',{name:'Revisar planilla'}).click();
  await page.getByRole('status').getByText(/2 filas con errores/).waitFor();
  assert.equal(await page.getByRole('button',{name:'Confirmar lote'}).count(),0);
  await page.screenshot({path:resolve(artifacts,'01-revision-padron.png')});
  await page.getByRole('button',{name:'Revisar fila 351'}).click();
  const review = page.locator('.pilot-edit');
  await review.getByLabel('Número de inscripción').fill('10350');
  await review.getByRole('button',{name:'Guardar revisión'}).click();
  await page.getByRole('button',{name:'Revisar planilla'}).click();
  await page.getByRole('status').getByText(/^0 filas/).waitFor();
  await page.getByLabel('Revisé las advertencias y los totales del lote').check();
  await page.getByRole('button',{name:'Confirmar lote'}).click();
  await page.getByRole('status').getByText(/Importación confirmada|lote ya estaba aplicado/).waitFor();
  const rosterApplied = rosterSource.map(row=>row.row===351?{...row,registration_number:'10350',skip:false,distinct:false}:row);
  const rosterRetry = ok(await secretary.rpc('pilot_import_roster',{...rosterArgs,p_rows:rosterApplied,p_apply:true}),'repetir lote de socios');
  assert.equal(rosterRetry.repeated,true);
  const people = ok(await admin.from('directory_people').select('id,account_id').eq('junta_id',org.junta_id)
    .like('name','Socio de prueba %'),'socios importados');
  assert.equal(people.length,350);
  assert.ok(people.every(row=>row.account_id===null));
  const homes = ok(await admin.from('households').select('id,address').eq('junta_id',org.junta_id)
    .like('address','Calle Ficticia %'),'domicilios importados');
  assert.equal(homes.length,201);
  const missingDates = await admin.from('directory_memberships').select('id',{count:'exact',head:true})
    .eq('junta_id',org.junta_id).eq('source','import').is('joined_on',null);
  assert.equal(missingDates.count,350);

  const current = new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',timeZone:'America/Santiago'}).format(new Date())+'-01';
  const comparison = historical.periods.includes(current) && months.some(mark=>mark.period===current&&mark.paid) ? current : months.find(mark=>mark.paid).period;
  const matchSource = historical.source.find(row=>row.months.some(m=>m.period===comparison&&m.paid));

  const match = homes.find(row=>row.address===matchSource.address);
  const existing = ok(await admin.from('member_dues').select('id,status').eq('household_id',match.id)
     .eq('period',comparison).maybeSingle(),'cuota que existe en caja');
  if (!existing) {
    ok(await admin.from('member_dues').insert({junta_id:org.junta_id,household_id:match.id,period:comparison,amount:rate}),'cuota sintética de cotejo');
    const payment = await page.request.post(origin.origin+'/api/dues/manual',{data:{
      householdId:match.id,action:'paid',method:'cash',periods:[comparison],
    }});
    assert.ok(payment.ok(),'pago de cotejo previo: '+await payment.text());
  }
  const ledger = () => admin.from('transactions').select('id,amount,net_amount,type,date').eq('junta_id',org.junta_id).order('id');
  const txBefore = ok(await ledger(),'caja anterior al lote');

  const historicalDry = ok(await treasurer.rpc('pilot_import_dues',duesArgs),'vista previa histórica');
  assert.equal(historicalDry.errors,0,JSON.stringify(historicalDry.rows.filter(row=>row.errors.length).slice(0,5)));
  assert.equal(historicalDry.summary.paid,179);
  assert.equal(historicalDry.summary.source_paid_total,268500);
  assert.equal(historicalDry.summary.confirmed_existing,1);
  assert.equal(historicalDry.summary.future_paid,months.filter(month=>month.paid&&month.period>current).length);
  assert.equal(historicalDry.summary.future_unpaid,months.filter(month=>month.paid===false&&month.period>current).length);
  const discrepant = ok(await treasurer.rpc('pilot_import_dues',{...duesArgs,p_rate:rate+500}),'tarifa contradictoria');
  assert.ok(discrepant.errors>0);
  const unrelatedSource = historical.source.find(row=>row.address!==matchSource.address && row.months.some(mark=>mark.paid===false));
  const staleHome = homes.find(home=>home.address===unrelatedSource.address);
  const stalePeriod = unrelatedSource.months.find(mark=>mark.paid===false).period;
  const concurrent = ok(await admin.from('member_dues').insert({
    junta_id:org.junta_id,household_id:staleHome.id,period:stalePeriod,amount:rate,
  }).select('id').single(),'cambio concurrente tras vista previa');
  const stale = await treasurer.rpc('pilot_import_dues',{...duesArgs,p_apply:true,p_review:historicalDry.review});
  assert.equal(stale.error?.code,'22023');
  assert.match(stale.error?.message ?? '',/cambios desde la vista previa/);
  ok(await admin.from('member_dues').delete().eq('id',concurrent.id),'reponer estado sintético');

  await page.goto(origin.origin+root+'?s=importar&modo=dues');
  await page.getByLabel('Planilla Excel o CSV').setInputFiles(fixture);
  await page.getByLabel('Cuota mensual de la fuente (CLP)').waitFor();
  assert.equal(await page.getByLabel('Cuota mensual de la fuente (CLP)').inputValue(),'1500');
  await page.getByRole('button',{name:'Revisar planilla'}).click();
  await page.getByText(/179 mensualidades pagadas/).waitFor();
  assert.match(await page.locator('.pilot-import-summary').innerText(),/268\.500/);
  await page.screenshot({path:resolve(artifacts,'02-revision-cuotas.png')});
  await page.getByLabel('Revisé las advertencias y los totales del lote').check();
  await page.getByRole('button',{name:'Confirmar lote'}).click();
  await page.getByRole('status').getByText(/Importación confirmada|lote ya estaba aplicado/).waitFor();
  const historyRetry = ok(await treasurer.rpc('pilot_import_dues',{...duesArgs,p_apply:true,p_review:historicalDry.review}),'repetir lote de cuotas');
  assert.equal(historyRetry.repeated,true);
  const batches = ok(await president.rpc('pilot_import_batches',{p_junta:org.junta_id}),'bitácora de Presidencia');
  assert.ok(batches.some(batch=>batch.kind==='roster'&&batch.summary.new===350));
  assert.ok(batches.some(batch=>batch.kind==='dues'&&batch.summary.paid===179));
  assert.deepEqual(ok(await outsider.rpc('pilot_import_batches',{p_junta:org.junta_id}),'bitácora entre juntas'),[]);
  const txAfter = ok(await ledger(),'caja posterior al lote');
  assert.deepEqual(txAfter,txBefore,'importar no crea ni altera asientos de caja');
  const reported = ok(await admin.from('member_dues').select('id,paid_at,transaction_id,payment_batch_id,manual_payment_method')
    .eq('junta_id',org.junta_id).eq('payment_source','historical'),'marcas históricas');
  assert.equal(reported.length,178);
  assert.ok(reported.every(row=>!row.paid_at&&!row.transaction_id&&!row.payment_batch_id&&!row.manual_payment_method));
  assert.equal(ok(await treasurer.rpc('pilot_treasury_receipt',{p_junta:org.junta_id,p_due:reported[0].id}),'recibo histórico'),null);

  const filters = '?s=cuotas&from=2026-10&months=15&q=Calle%20Ficticia';
  await page.goto(origin.origin+root+filters);
  await page.getByRole('heading',{name:'Cuotas por domicilio',exact:false}).waitFor();
  await page.getByText('201 domicilios',{exact:true}).waitFor();
  await page.screenshot({path:resolve(artifacts,'03-cuadricula-tesoreria.png')});
  const exportPath=await page.getByRole('link',{name:'Exportar Excel'}).getAttribute('href');
  const exported = await page.request.get(new URL(exportPath,origin).href);
  assert.ok(exported.ok(),'Excel generado: '+exported.status());
  const xlsx = await readWorkbook(await exported.body());
  assert.deepEqual(xlsx.map(tab=>tab.sheet),['Cuadrícula','Detalle','Recaudación']);
  assert.equal(xlsx[0].data.length,202);
  assert.equal(xlsx[1].data.length,3016);
  assert.ok(xlsx[1].data.some(row=>row[4]==='Futura'&&row[5]===1500));
  assert.ok(xlsx[2].data.some(row=>row[0]==='Pagos históricos importados'&&row[1]===267000));
  assert.ok(xlsx[2].data.some(row=>row[0]==='Cuotas pagadas'&&row[1]===268500));

  await page.goto(origin.origin+root+'?s=cuotas&from='+comparison.slice(0,7)+'&months=2&q='+encodeURIComponent(match.address));
  const proof = page.getByRole('link',{name:'Comprobante',exact:true}).first();
  await proof.click();
  await page.getByRole('heading',{name:'Comprobante de cuota'}).waitFor();
  await page.getByText(match.address,{exact:true}).waitFor();
  await page.getByRole('button',{name:'Imprimir o guardar PDF'}).waitFor();
  const download=await page.getByRole('link',{name:'Descargar comprobante'}).getAttribute('href');
  const pdf=await page.request.get(origin.origin+download);
  assert.equal(pdf.status(),200);
  assert.equal(pdf.headers()['content-type'],'application/pdf');
  const bytes=await pdf.body();
  assert.equal(bytes.subarray(0,8).toString('ascii'),'%PDF-1.7');
  await writeFile(resolve(artifacts,'comprobante-tesoreria.pdf'),bytes);
  await page.screenshot({path:resolve(artifacts,'04-comprobante-acreditado.png')});

  const firstHome=homes.find(home=>home.address==='Calle Ficticia 01 101');
  await page.goto(origin.origin+root+'?s=cuotas&from='+current.slice(0,7)+'&months=2&q='+encodeURIComponent(firstHome.address));
  const row=page.getByRole('row').filter({has:page.getByRole('link',{name:firstHome.address,exact:true})});
  await row.waitFor();
  const monthsToPay = row.getByRole('checkbox',{name:/Seleccionar Calle Ficticia/});
  if (await monthsToPay.count()===2) {
    await monthsToPay.nth(0).check();
    await monthsToPay.nth(1).check();
    await page.getByRole('heading',{name:'Registrar en '+firstHome.address}).waitFor();
    await page.getByRole('button',{name:'Confirmar en Tesorería'}).click();
    await row.getByRole('link',{name:'Comprobante',exact:true}).first().waitFor();
    const links = await row.getByRole('link',{name:'Comprobante',exact:true}).count();
    assert.equal(links,2);
  } else assert.equal(await row.getByRole('link',{name:'Comprobante',exact:true}).count(),2,'ya se registró el pago de los dos períodos');

  await page.goto(origin.origin+root+'?s=cuotas&from='+current.slice(0,7)+'&months=2&q=Calle%20Ficticia%2001');
  const qrBoxes=page.getByRole('checkbox',{name:'QR',exact:true});
  await qrBoxes.nth(0).check();
  await qrBoxes.nth(1).check();
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'Emitir 2 QR de prueba'}).click();
  await page.getByRole('heading',{name:'Hoja de QR para entrega individual'}).waitFor();
  assert.equal(await page.getByRole('img',{name:/QR del domicilio/}).count(),2);
  console.log('PILOT_CHROMIUM=PASSED previsualización, doble confirmación, repetición, Excel, comprobante, pago múltiple y QR individuales.');
} finally { await browser.close(); }

const mobile = await webkit.launch();
try {
  const page = await mobile.newPage(devices['iPhone 13']);
  await login(page,email.treasurer);
  await page.goto(origin.origin+root+'?s=cuotas&from=2026-10&months=15&q=Calle%20Ficticia');
  await page.getByRole('heading',{name:'Cuotas por domicilio',exact:false}).waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'solo la cuadrícula puede desplazarse horizontalmente');
  assert.ok(await page.locator('.pilot-grid').evaluate(node=>node.scrollWidth>node.clientWidth));
  await page.screenshot({path:resolve(artifacts,'05-cuadricula-movil.png')});
  console.log('PILOT_WEBKIT=PASSED cuadrícula accesible en iPhone 13 emulado.');
} finally { await mobile.close(); }

console.log('PILOT_DATABASE=PASSED dos organizaciones, RLS, 350 socios, 201 domicilios, 179 marcas de pago y $268.500 sin doble contabilización.');
