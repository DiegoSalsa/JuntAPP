import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit, devices } from 'playwright-core';
import { createClient } from '@supabase/supabase-js';
import { createIndependentDemoAccount } from './juntapp-v2-accounts.mjs';

const api=new URL(process.env.API_URL);
const origin=new URL(process.env.NEXT_PUBLIC_APP_URL);
for(const target of [api,origin])assert.equal(target.hostname,'127.0.0.1');
assert.equal(process.env.JUNTAPP_LOCAL_ONLY,'1');
const password=process.env.JUNTAPP_DEMO_PASSWORD;
const fixtures=JSON.parse(await readFile(process.env.JUNTAPP_DEMO_FIXTURE,'utf8'));
const artifact=resolve(process.env.JUNTAPP_DEMO_ARTIFACTS||'.test-artifacts/juntapp-v2');
await mkdir(artifact,{recursive:true});
const anon=process.env.PUBLISHABLE_KEY||process.env.ANON_KEY;
const service=process.env.SECRET_KEY||process.env.SERVICE_ROLE_KEY;
const config={auth:{persistSession:false,autoRefreshToken:false}};
const admin=createClient(api.href,service,config);
const anonymous=createClient(api.href,anon,config);
const {org,other,homes,tokens,email}=fixtures;
const root='/gestion/'+org.junta_id;
const portal='/junta/'+org.place+'-demo';
const address=new URL(origin).origin;

function ok(result,label){
  assert.equal(result.error,null,label+': '+result.error?.message);
  return result.data;
}
async function auth(user){
  const client=createClient(api.href,anon,config);
  ok(await client.auth.signInWithPassword({email:user,password}),'autenticación Supabase real');
  return client;
}
const president=await auth(org.email);
const otherPresident=await auth(other.email);
const secretary=await auth(email.secretary);
const treasurer=await auth(email.treasurer);
const neighbor=await auth(email.neighbor);
const claimEmail='cuenta-'+Date.now()+'@cuentas.example.invalid';
const account=ok(await createIndependentDemoAccount(admin,{
  email:claimEmail,password,juntaId:org.junta_id,name:'Cuenta piloto',
}), 'crear cuenta sintética separada').user;
assert.equal(Boolean(ok(await admin.auth.admin.getUserById(account.id),'leer metadatos de Auth').user.user_metadata.juntapp_provision_code),false);
const claimant=await auth(claimEmail);
assert.deepEqual(ok(await admin.from('profiles').select('id').eq('id',account.id),'cuenta sin perfil heredado'),[]);
assert.ok((await otherPresident.rpc('change_junta_mandate',{
  p_junta:other.junta_id,p_account:account.id,p_position:'dirigente',
})).error);
ok(await president.rpc('change_junta_mandate',{
  p_junta:org.junta_id,p_account:account.id,p_position:'dirigente',
}), 'asignar cargo a cuenta sin membresía');
assert.equal(ok(await claimant.rpc('junta_can',{p_junta:org.junta_id,p_capability:'portal.edit'}),'cargo sin membresía'),true);
ok(await president.rpc('change_junta_mandate',{
  p_junta:org.junta_id,p_account:account.id,p_position:null,
}), 'revocar cargo independiente');
const claimDetails={name:'Persona cuenta '+Date.now(),email:claimEmail,joined_on:'2025-01-01'};
const claimId=ok(await president.rpc('directory_save_member',{
  p_junta:org.junta_id,p_id:null,p_fields:claimDetails,
}), 'inscribir sin crear cuenta');
const claimArgs={p_junta:org.junta_id,p_kind:'members',p_selected:claimId};
assert.equal(ok(await president.rpc('directory_page',claimArgs),'ficha anterior al vínculo').detail.account_id,null);
assert.equal(ok(await claimant.rpc('directory_claim_account',{p_slug:other.place+'-demo'}),'otra junta'),false);
assert.equal(ok(await claimant.rpc('directory_claim_account',{p_slug:org.place+'-demo'}),'vínculo voluntario'),true);
assert.equal(ok(await claimant.rpc('directory_claim_account',{p_slug:org.place+'-demo'}),'vínculo repetible'),true);
assert.equal(ok(await president.rpc('directory_page',claimArgs),'ficha vinculada').detail.account_id,account.id);
assert.ok((await anonymous.rpc('directory_claim_account',{p_slug:org.place+'-demo'})).error);
assert.ok((await anonymous.from('directory_people').select('id')).error);
assert.ok((await anonymous.rpc('directory_save_household',{p_junta:org.junta_id,p_id:null,p_address:'Calle Prueba 60'})).error);
assert.deepEqual(ok(await otherPresident.from('directory_people').select('id').eq('junta_id',org.junta_id),'RLS dos juntas'),[]);
assert.deepEqual(ok(await neighbor.from('directory_people').select('id').eq('junta_id',org.junta_id),'RLS de vecinos'),[]);
assert.ok((await otherPresident.rpc('directory_save_household',{p_junta:org.junta_id,p_id:null,p_address:'Calle Prueba 60'})).error);
assert.ok((await treasurer.rpc('directory_save_member',{p_junta:org.junta_id,p_id:null,p_fields:{name:'Bloqueado'}})).error);
assert.ok((await anonymous.from('portal_entries').select('body')).error);
const publicRecords=ok(await anonymous.rpc('portal_public_entries',{p_slug:org.place+'-demo'}),'proyección pública');
assert.ok(publicRecords.some(row=>row.kind==='transparency'));
assert.ok(publicRecords.every(row=>!row.title.includes('BORRADOR')));
const hidden=await fetch(address+'/api/portal/media/'+org.junta_id+'/borrador-demo.jpg');
assert.equal(hidden.status,404);
const visible=await fetch(address+'/api/portal/media/'+org.junta_id+'/portada-demo.jpg');
assert.equal(visible.status,200);
assert.match(visible.headers.get('content-type')??'',/^image\//);
assert.ok((await otherPresident.storage.from('website-media').download(org.junta_id+'/borrador-demo.jpg')).error);
assert.ok((await otherPresident.storage.from('portal-docs').upload(org.junta_id+'/00000000-1111-4111-8111-111111111111.pdf',new Blob(['%PDF-'],{type:'application/pdf'}))).error);
const publishedDoc=publicRecords.find(row=>row.has_file);
const pdf=await fetch(address+'/api/portal/documento/'+publishedDoc.id);
assert.equal(pdf.status,200);assert.match(pdf.headers.get('content-type')??'',/^application\/pdf/);
assert.equal((await fetch(address+'/api/portal/documento/11110000-1111-4111-8111-111111111115')).status,404);

const secretaryId=(await secretary.auth.getUser()).data.user.id;
assert.equal(ok(await secretary.rpc('junta_can',{p_junta:org.junta_id,p_capability:'roster.write'}),'Secretaría'),true);
assert.ok((await secretary.from('website_pages').update({published:false}).eq('junta_id',org.junta_id)).error);
assert.ok((await secretary.rpc('change_junta_mandate',{p_junta:org.junta_id,p_account:secretaryId,p_position:'presidente'})).error);
ok(await president.rpc('change_junta_mandate',{p_junta:org.junta_id,p_account:secretaryId,p_position:null}), 'revocar');
assert.equal(ok(await secretary.rpc('junta_can',{p_junta:org.junta_id,p_capability:'roster.write'}),'revocación instantánea'),false);
assert.ok((await secretary.storage.from('website-media').download(org.junta_id+'/borrador-demo.jpg')).error);
assert.ok((await secretary.rpc('directory_save_household',{p_junta:org.junta_id,p_id:null,p_address:'Calle Revocación 42'})).error);
ok(await president.rpc('change_junta_mandate',{p_junta:org.junta_id,p_account:secretaryId,p_position:'secretario'}), 'reponer cargo');
assert.equal(ok(await secretary.rpc('junta_can',{p_junta:org.junta_id,p_capability:'roster.write'}),'restaurar acceso'),true);
assert.equal(ok(await admin.rpc('directory_backfill'),'repetir backfill').imported,0);
assert.equal(ok(await admin.rpc('directory_backfill'),'repetir backfill de nuevo').imported,0);
console.log('V2_AUTH_RLS_STORAGE=PASSED Auth real, privilegios, revocación, Storage, portal y backfill repetido.');

const browser=await chromium.launch();
try {
  const context=await browser.newContext({viewport:{width:1440,height:1050}});
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(address+'/login?destino=gestion');
  await page.locator('#email').fill(org.email);
  await page.locator('#password').fill(password);
  await page.getByRole('button',{name:'Ingresar',exact:true}).click();
  await page.waitForURL('**/gestion/'+org.junta_id);
  await page.getByRole('heading',{name:'Socios',exact:true}).waitFor();
  await page.screenshot({path:resolve(artifact,'01-panel-socios.png')});

  await page.getByRole('navigation',{name:'Gestión de la junta'}).getByRole('link',{name:'Domicilios'}).click();
  await page.getByRole('heading',{name:'Domicilios',exact:true,level:1}).waitFor();
  await page.getByRole('link',{name:'Ver domicilio Pasaje Los Arrayanes 72'}).click();
  await page.getByRole('heading',{name:'Residentes e historial'}).waitFor();
  await page.screenshot({path:resolve(artifact,'02-ficha-domicilio.png')});

  const mobile=await browser.newContext({ ...devices['iPhone 13'] });
  const mobilePage=await mobile.newPage();
  await mobilePage.goto(address+portal);
  await mobilePage.getByRole('heading',{name:'Un barrio que se encuentra'}).waitFor();
  await mobilePage.screenshot({path:resolve(artifact,'04-portal-movil.png')});
  const desktop=await browser.newPage({viewport:{width:1440,height:1000}});
  await desktop.goto(address+'/sitio/'+org.place+'-demo');
  await desktop.waitForURL('**'+portal);
  await desktop.getByRole('heading',{name:'Un barrio que se encuentra'}).waitFor();
  await desktop.screenshot({path:resolve(artifact,'03-portal-publico.png')});

  const editor=await browser.newPage({viewport:{width:1440,height:1050}});
  const originalDraft=ok(await president.from('website_pages').select('draft_content').eq('junta_id',org.junta_id)
    .single(),'borrador antes de probar el editor').draft_content;
  try {
    await editor.goto(address+'/login?destino=gestion');
    await editor.locator('#email').fill(email.secretary);
    await editor.locator('#password').fill(password);
    await editor.getByRole('button',{name:'Ingresar',exact:true}).click();
    await editor.waitForURL('**/gestion/'+org.junta_id);
    await editor.goto(address+root+'?s=editor');
    await editor.getByRole('tab',{name:'Textos',exact:true}).click();
    await editor.getByLabel('Título principal',{exact:true}).fill('Borrador de Secretaría para revisión');
    await editor.getByRole('button',{name:'Guardar borrador',exact:true}).click();
    await editor.getByRole('status').getByText(/Borrador guardado/).waitFor();
    assert.equal(await editor.getByRole('button',{name:'Publicar página',exact:true}).count(),0);
    assert.equal(ok(await anonymous.rpc('get_public_website',{p_slug:org.place+'-demo'}),'portada pública tras guardar borrador')
      .content.title,'Un barrio que se encuentra');
  } finally {
    ok(await president.from('website_pages').update({draft_content:originalDraft}).eq('junta_id',org.junta_id),'reponer borrador demo');
    await editor.close();
  }

  await mobilePage.goto(address+portal+'/pagar#'+tokens.pending.revoked);
  await mobilePage.getByRole('button',{name:'Usar dirección del enlace'}).click();
  await mobilePage.getByRole('alert').getByText(/enlace ya no están disponibles/).waitFor();
  await mobilePage.goto(address+portal+'/pagar?modo=seleccion#'+tokens.pending.valid);
  await mobilePage.getByRole('button',{name:'Usar dirección del enlace'}).click();
  await mobilePage.getByText('Elegir períodos',{exact:true}).waitFor();
  assert.ok(!(new URL(mobilePage.url())).hash);
  await mobilePage.getByText('Elegir períodos',{exact:true}).click();
  assert.ok(await mobilePage.getByRole('checkbox').count()>=12);
  await mobilePage.getByRole('button',{name:'Ver monto'}).click();
  await mobilePage.getByRole('button',{name:'Continuar al pago de prueba'}).waitFor();
  await mobilePage.screenshot({path:resolve(artifact,'05-pago-qr-movil.png'),fullPage:true});

  await desktop.goto(address+portal+'/pagar#'+tokens.current.valid);
  await desktop.getByRole('button',{name:'Usar dirección del enlace'}).click();
  await desktop.getByText(/Período actual ·/).waitFor();
  assert.equal(await desktop.getByRole('checkbox').count(),0);
  await desktop.screenshot({path:resolve(artifact,'07-pago-qr-periodo-actual.png')});

  await page.getByText('Prototipo QR de cuotas',{exact:true}).click();
  await page.getByLabel('Emitir enlace temporal de una hora').check();
  await page.getByRole('button',{name:'Emitir o reemplazar acceso'}).click();
  await page.getByRole('img',{name:'QR de acceso al prototipo de cuotas'}).waitFor();
  const temp=await page.getByRole('link',{name:'Abrir acceso de prueba'}).getAttribute('href');
  assert.ok(temp && !temp.includes(org.junta_id) && !temp.includes(homes.unoccupied));
  await mobilePage.goto(temp);
  await mobilePage.getByRole('button',{name:'Usar dirección del enlace'}).click();
  await mobilePage.getByText(/Período actual ·/).waitFor();

  await page.getByRole('listitem').filter({hasText:/Período actual · Temporal · Vigente/}).getByRole('button',{name:'Revocar'}).click();
  await page.getByRole('status').getByText(/Acceso revocado/).waitFor();
  assert.equal((await mobilePage.request.get(address+'/api/cuotas-demo?slug='+org.place+'-demo')).status(),404);

  await page.goto(address+root+'?s=socios&action=import');
  await page.getByLabel('Archivo CSV o Excel').setInputFiles(fileURLToPath(new URL('./fixtures/juntapp-padron-preview.xlsx',import.meta.url)));
  await page.getByText('Número de inscripción duplicado',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Confirmar importación'}).count(),0);
  await page.getByLabel('Archivo CSV o Excel').setInputFiles({name:'padrón.csv',mimeType:'text/csv',buffer:Buffer.from('Nombre;Inscripción\nSocio Ensayo UI '+Date.now()+';E2E-'+Date.now()+'\n')});
  await page.getByRole('button',{name:'Confirmar importación'}).click();
  await page.getByRole('status').getByText(/1 socios inscritos/).waitFor();

  await page.goto(address+root+'?s=socios&action=new');
  await page.getByLabel('Nombre completo').fill('Socio Registrado Por UI '+Date.now());
  await page.getByRole('button',{name:'Guardar inscripción'}).click();
  await page.getByRole('link',{name:'Abrir ficha',exact:true}).click();
  await page.getByText('Dar de baja',{exact:true}).click();
  await page.getByLabel('Motivo').fill('Baja sintética de verificación');
  await page.getByRole('button',{name:'Confirmar baja'}).click();
  await page.getByText(/Baja del.*Baja sintética de verificación/).waitFor();
  await page.getByText('Nueva inscripción',{exact:true}).click();
  await page.getByLabel('Fecha de reincorporación').fill(new Intl.DateTimeFormat('en-CA',{timeZone:'America/Santiago'}).format(new Date()));
  await page.getByRole('button',{name:'Confirmar nueva inscripción'}).click();
  await page.getByRole('status').getByText('Nueva inscripción registrada.').waitFor();
  await page.getByRole('link',{name:'Abrir ficha',exact:true}).click();
  await page.getByRole('list',{name:'Afiliaciones anteriores'}).waitFor();
  assert.deepEqual(errors,[]);

  const before=ok(await admin.from('member_dues').select('id').eq('household_id',homes.unoccupied),'cuotas antes de pago manual').length;
  const month=new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',timeZone:'America/Santiago'}).format(new Date());
  const manual=await context.request.post(address+'/api/dues/manual',{data:{householdId:homes.unoccupied,action:'paid',method:'cash',periods:[month+'-01']}});
  assert.ok(manual.ok(),'registro manual para domicilio sin perfiles: '+await manual.text());
  const updated=ok(await admin.from('member_dues').select('id,status,profile_id').eq('household_id',homes.unoccupied),'cuotas después de pago manual');
  assert.equal(updated.length,Math.max(1,before));
  assert.ok(updated.some(row=>row.status==='paid'&&!row.profile_id));
  const officialTreasury=(await treasurer.auth.getUser()).data.user.id;
  ok(await president.rpc('change_junta_mandate',{
    p_junta:org.junta_id,p_account:officialTreasury,p_position:null,
  }), 'revocar Tesorería antes del reemplazo explícito');
  ok(await president.rpc('change_junta_mandate',{
    p_junta:org.junta_id,p_account:account.id,p_position:'tesorero',
  }), 'traspasar Tesorería a cuenta sin perfil');
  const financeTab=await browser.newPage();
  try {
    await financeTab.goto(address+'/login?destino=gestion');
    await financeTab.locator('#email').fill(claimEmail);
    await financeTab.locator('#password').fill(password);
    await financeTab.getByRole('button',{name:'Ingresar',exact:true}).click();
    await financeTab.waitForURL('**/gestion/'+org.junta_id);
    await financeTab.getByRole('heading',{level:1,name:'Domicilios'}).waitFor();
    const apiBody={householdId:homes.unoccupied,periods:[month+'-01']};
    const reversal=await financeTab.request.post(address+'/api/dues/manual',{data:{...apiBody,action:'pending'}});
    assert.ok(reversal.ok(),'reversa por Tesorería sin perfil: '+await reversal.text());
    const redo=await financeTab.request.post(address+'/api/dues/manual',{data:{...apiBody,action:'paid',method:'transfer'}});
    assert.ok(redo.ok(),'registro por Tesorería sin perfil: '+await redo.text());
    const entry=ok(await admin.from('transactions').select('created_by').eq('id',(await redo.json()).transactionId)
      .single(),'atribución de la caja');
    assert.equal(entry.created_by,account.id);
  } finally {
    ok(await president.rpc('change_junta_mandate',{
      p_junta:org.junta_id,p_account:account.id,p_position:null,
    }), 'revocar Tesorería temporal');
    ok(await president.rpc('change_junta_mandate',{
      p_junta:org.junta_id,p_account:officialTreasury,p_position:'tesorero',
    }), 'reponer Tesorería');
    await financeTab.close();
  }
  console.log('V2_CHROMIUM=PASSED panel, portal, importación, baja, pago y reversa manual con mandato independiente, QR A/B y enlace temporal.');
}finally {await browser.close();}

const ios=await webkit.launch();
try {
  const page=await ios.newPage(devices['iPhone 13']);
  await page.goto(address+portal);
  await page.getByRole('heading',{name:'Un barrio que se encuentra'}).waitFor();
  const layout = await page.evaluate(() => ({
    viewport: innerWidth,
    document: document.documentElement.scrollWidth,
    overflowing: [...document.querySelectorAll('aside, main, section, form, nav, input')]
      .filter(element => element.getBoundingClientRect().right > innerWidth)
      .map(element => element.className || element.tagName),
  }));
  assert.ok(layout.document <= layout.viewport, JSON.stringify(layout));
  await page.goto(address+'/login?destino=gestion');
  await page.locator('#email').fill(org.email);
  await page.locator('#password').fill(password);
  await page.getByRole('button',{name:'Ingresar',exact:true}).click();
  await page.waitForURL('**/gestion/'+org.junta_id);
  await page.getByRole('heading',{name:'Socios',exact:true}).waitFor();
  const panelLayout = await page.evaluate(() => ({
    viewport: innerWidth,
    document: document.documentElement.scrollWidth,
    overflowing: [...document.querySelectorAll('aside, main, section, form, nav, input')]
      .filter(element => element.getBoundingClientRect().right > innerWidth)
      .map(element => element.className || element.tagName),
  }));
  assert.ok(panelLayout.document <= panelLayout.viewport, JSON.stringify(panelLayout));
  assert.equal(await page.locator('.g-junta strong').evaluate(element=>getComputedStyle(element).color),'rgb(3, 22, 54)');
  assert.equal(await page.locator('h1').evaluate(element=>getComputedStyle(element).textTransform),'none');
  assert.ok(await page.getByRole('link',{name:'JuntAPP',exact:true}).getByRole('img',{name:'JuntAPP'}).evaluate(image=>image.complete&&image.naturalWidth>0));
  await page.screenshot({path:resolve(artifact,'06-panel-movil.png')});
  console.log('V2_WEBKIT_MOBILE=PASSED portal y panel sin desborde de la página.');
}finally{await ios.close();}
