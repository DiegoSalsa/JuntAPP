import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { createClient } from '@supabase/supabase-js';

assert.equal(process.env.JUNTAPP_LOCAL_ONLY,'1');
const app=new URL(process.env.NEXT_PUBLIC_APP_URL);
const db=new URL(process.env.API_URL);
assert.equal(app.hostname,'127.0.0.1');assert.equal(db.hostname,'127.0.0.1');
const fixture=JSON.parse(await readFile(process.env.JUNTAPP_DEMO_FIXTURE,'utf8'));
const {org,other,email}=fixture;
const password=process.env.JUNTAPP_DEMO_PASSWORD;
const output=resolve(process.env.JUNTAPP_DEMO_ARTIFACTS||'.test-artifacts/operational-pilot');
await mkdir(output,{recursive:true});
const client=()=>createClient(db.href,process.env.PUBLISHABLE_KEY||process.env.ANON_KEY,{auth:{persistSession:false}});
const admin=createClient(db.href,process.env.SECRET_KEY||process.env.SERVICE_ROLE_KEY,{auth:{persistSession:false}});
const president=client();
const root=app.origin+'/gestion/'+org.junta_id;
const portal=app.origin+'/junta/'+org.place+'-demo';
const pdf={name:'acta-sintetica.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\n% archivo sintético de verificación\n%%EOF')};
const suffix=Date.now();
const officeTitle='Acta de validación '+suffix;
const tokenEmail='apoyo@mirador.example.invalid';

function result(entry){
  assert.equal(entry.error,null,entry.error?.message);return entry.data;
}
async function login(page,account,management=true){
  await page.goto(app.origin+'/login'+(management?'?destino=gestion':''));
  await page.locator('#email').fill(account);
  await page.locator('#password').fill(password);
  await page.getByRole('button',{name:'Ingresar',exact:true}).click();
  await page.waitForURL('**/gestion/'+org.junta_id);
}
async function waitFor(check){
  for(let i=0;i<35;i++){if(await check())return;await new Promise(resolve=>setTimeout(resolve,200));}
  assert.fail('El estado esperado no apareció');
}

const browser=await chromium.launch();
let delegate;
try{
  result(await president.auth.signInWithPassword({email:org.email,password}));
  delegate=result(await client().auth.signInWithPassword({email:tokenEmail,password})).user.id;
  result(await president.rpc('configure_junta_mandate',{p_junta:org.junta_id,p_account:delegate,p_position:'dirigente',
    p_expires_at:null,p_capabilities:['finance.settings','finance.read'],p_confirm_transfer:false}));
  const delegatePage=await browser.newPage();
  await login(delegatePage,tokenEmail,false);
  assert.equal((await delegatePage.request.post(app.origin+'/api/dues/settings',{data:{juntaId:other.junta_id,amount:4500}})).status(),403);
  const adjust=await delegatePage.request.post(app.origin+'/api/dues/settings',{data:{juntaId:org.junta_id,amount:4500}});
  assert.ok(adjust.ok(),await adjust.text());
  await delegatePage.close();

  const secretary=await browser.newPage({viewport:{width:1440,height:1000}});
  await login(secretary,email.secretary);
  await secretary.goto(root+'?s=documentos&action=new');
  const form=secretary.locator('form').filter({has:secretary.getByRole('button',{name:'Guardar documento'})});
  await form.getByLabel('Título').fill(officeTitle);
  await form.getByLabel('Categoría').fill('Actas');
  await form.getByLabel('Adjunto').setInputFiles(pdf);
  await form.getByRole('button',{name:'Guardar documento'}).click();
  await secretary.getByRole('status').getByText(/Versión guardada/).waitFor();
  await secretary.getByRole('link',{name:'Abrir ficha'}).click();
  const doc=new URL(secretary.url()).searchParams.get('id');
  await secretary.getByRole('heading',{name:'Historial de versiones'}).waitFor();
  assert.equal(await secretary.getByRole('button',{name:'Publicar versión 1'}).count(),0);
  const file=await secretary.getByRole('link',{name:/Versión 1 · acta/}).getAttribute('href');
  const visitor=await browser.newContext();
  assert.equal((await visitor.request.get(app.origin+file)).status(),401);
  const publicFile=app.origin+'/api/gestion/archivo/'+doc+'?portal='+org.place+'-demo';
  assert.equal((await visitor.request.get(publicFile)).status(),404);
  assert.deepEqual(await (await secretary.request.get(app.origin+file)).body(),pdf.buffer);
  await secretary.screenshot({path:resolve(output,'secretaria-historial.png'),fullPage:true});

  const manager=await browser.newPage({viewport:{width:1440,height:1000}});
  await login(manager,org.email,false);
  await manager.goto(root+'?s=documentos&id='+doc);
  await manager.getByRole('button',{name:'Publicar versión 1'}).click();
  await waitFor(async()=> (await visitor.request.get(publicFile)).status()===200);
  const publicPage=await visitor.newPage();
  await publicPage.goto(portal);
  await publicPage.getByRole('heading',{name:officeTitle}).waitFor();
  await manager.getByRole('button',{name:'Retirar publicación'}).click();
  await waitFor(async()=> (await visitor.request.get(publicFile)).status()===404);
  await manager.getByRole('button',{name:'Archivar documento'}).click();
  await manager.getByRole('button',{name:'Recuperar del archivo'}).waitFor();
  assert.ok((await manager.request.get(app.origin+'/api/gestion/documentos-csv?junta='+org.junta_id)).ok());

  await manager.goto(root+'?s=cuotas&vista=caja');
  await manager.getByText('Registrar ingreso o egreso',{exact:true}).click();
  await manager.getByLabel('Monto en pesos').fill('3450');
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Santiago'}).format(new Date());
  await manager.locator('input[name=date]').fill(today);
  const cashTitle='Ingreso operativo '+suffix;
  await manager.getByLabel('Concepto',{exact:true}).fill(cashTitle);
  await manager.getByRole('button',{name:'Registrar movimiento'}).click();
  await manager.getByRole('link',{name:cashTitle}).click();
  await manager.getByText('Adjuntar respaldo privado',{exact:true}).click();
  await manager.getByLabel('Archivo').setInputFiles({...pdf,name:'respaldo-sintetico.pdf'});
  await manager.getByRole('button',{name:'Guardar adjunto'}).click();
  const attachment=manager.getByRole('link',{name:'respaldo-sintetico.pdf'});
  assert.deepEqual(await (await manager.request.get(app.origin+await attachment.getAttribute('href'))).body(),pdf.buffer);
  await manager.getByText('Revertir movimiento de caja',{exact:true}).click();
  await manager.getByLabel('Motivo').fill('Rectificación de ensayo');
  await manager.getByRole('button',{name:'Confirmar reversión'}).click();
  await manager.getByText(/Revertido por el movimiento/).waitFor();
  await manager.screenshot({path:resolve(output,'tesoreria-reversa-adjunto.png'),fullPage:true});

  await manager.getByRole('link',{name:'Conciliación de invitados',exact:true}).click();
  await manager.getByRole('heading',{name:'Operaciones por revisar'}).waitFor();
  await manager.getByText('No hay excepciones de pagos invitados.').waitFor();

  await manager.getByRole('link',{name:'Rendiciones',exact:true}).click();
  await manager.getByText('Preparar rendición',{exact:true}).click();
  await manager.getByLabel('Título').fill('Rendición del ensayo '+suffix);
  await manager.getByLabel('Desde',{exact:true}).fill(today);
  await manager.getByLabel('Hasta',{exact:true}).fill(today);
  await manager.getByLabel('Incluir detalle de movimientos').check();
  await manager.getByRole('button',{name:'Guardar borrador'}).click();
  await manager.getByRole('link',{name:'Abrir ficha'}).click();
  await manager.getByText('Borrador de rendición',{exact:true}).waitFor();
  await manager.screenshot({path:resolve(output,'rendicion-preliminar.png'),fullPage:true});

  await manager.goto(root+'?s=comunicaciones');
  await manager.getByLabel('Título').fill('Comunicado de ensayo '+suffix);
  await manager.getByLabel('Mensaje').fill('Convocatoria sintética para validar los avisos de la organización.');
  await manager.getByRole('button',{name:'Publicar comunicado'}).click();
  await manager.getByRole('heading',{name:'Comunicado de ensayo '+suffix}).waitFor();
  await manager.screenshot({path:resolve(output,'comunicaciones.png'),fullPage:true});

  await manager.getByRole('link',{name:'Actividades y beneficios del portal'}).click();
  await manager.getByRole('link',{name:'Nuevo contenido'}).click();
  const activityTitle='Jornada vecinal de ensayo '+suffix;
  const activity=manager.locator('form').filter({has:manager.getByRole('button',{name:'Guardar contenido'})});
  await activity.getByLabel('Sección').selectOption('activity');
  await activity.getByLabel('Título').fill(activityTitle);
  await activity.getByLabel('Descripción').fill('Actividad sintética para validar la agenda del portal.');
  await activity.getByLabel('Publicar en el portal público').check();
  await activity.getByRole('button',{name:'Guardar contenido'}).click();
  await manager.getByRole('row').filter({hasText:activityTitle}).getByText('Publicado',{exact:true}).waitFor();
  await publicPage.reload();
  await publicPage.goto(portal+'#actividades');
  await publicPage.getByRole('heading',{name:activityTitle}).waitFor();
  await publicPage.screenshot({path:resolve(output,'actividad-portal.png'),fullPage:true});
  await manager.getByRole('link',{name:'Nuevo contenido'}).click();
  const benefitTitle='Beneficio vecinal de ensayo '+suffix;
  await activity.getByLabel('Sección').selectOption('benefit');
  await activity.getByLabel('Título').fill(benefitTitle);
  await activity.getByLabel('Descripción').fill('Beneficio sintético para validar el portal vecinal.');
  await activity.getByLabel('Publicar en el portal público').check();
  await activity.getByRole('button',{name:'Guardar contenido'}).click();
  await manager.getByRole('row').filter({hasText:benefitTitle}).getByText('Publicado',{exact:true}).waitFor();
  await publicPage.reload();
  await publicPage.getByRole('heading',{name:benefitTitle}).waitFor();

  const address='Pasaje Presupuesto '+(suffix%100000);
  result(await admin.from('households').insert({junta_id:org.junta_id,address,normalized_address:address.toLowerCase()}));
  const post=(operation,data)=>visitor.request.post(app.origin+'/api/cuotas-demo',{
    headers:{origin:app.origin},data:{operation,slug:org.place+'-demo',...data},
  });
  const open=await post('address',{address});
  assert.ok(open.ok(),await open.text());
  const calendar=await open.json();
  // Use two selections for the same address to exercise the durable house budget, independent of a single tab.
  const otherSelection=await (await post('address',{address})).json();
  for(let i=0;i<8;i++) {
    const selection=i%2?calendar.selection:otherSelection.selection;
    const rejected=await post('reserve',{selection,periods:[calendar.currentPeriod],amount:1});
    assert.equal(rejected.status(),409,await rejected.text());
  }
  const throttled=await post('reserve',{selection:calendar.selection,periods:[calendar.currentPeriod],amount:1});
  assert.equal(throttled.status(),429,await throttled.text());
  await visitor.close();
}finally{
  if(delegate) result(await president.rpc('change_junta_mandate',{p_junta:org.junta_id,p_account:delegate,p_position:'dirigente'}));
  await browser.close();
}
console.log('OPERATIONAL_PILOT_UI=PASSED profile-free rates, private Storage, publication and withdrawal, cash reversal, drafts, reconciliation, communications, public activities and benefits, durable rejected-attempt budget.');
