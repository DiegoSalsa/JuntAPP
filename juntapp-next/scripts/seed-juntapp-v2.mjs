import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { createHash,randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createIndependentDemoAccount } from './juntapp-v2-accounts.mjs';

const endpoint=new URL(process.env.API_URL??process.env.NEXT_PUBLIC_SUPABASE_URL);
assert.equal(endpoint.hostname,'127.0.0.1','Este seed solo acepta Supabase local');
assert.equal(process.env.JUNTAPP_LOCAL_ONLY,'1','Habilita el modo local de demostración');
const password=process.env.JUNTAPP_DEMO_PASSWORD;
assert.ok(password?.length>=10,'Configura JUNTAPP_DEMO_PASSWORD');
const service=process.env.SECRET_KEY??process.env.SERVICE_ROLE_KEY??process.env.SUPABASE_SERVICE_ROLE_KEY;
const anon=process.env.PUBLISHABLE_KEY??process.env.ANON_KEY??process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
assert.ok(service&&anon,'Exporta las claves del stack aislado');
const options={auth:{persistSession:false,autoRefreshToken:false}};
const admin=createClient(endpoint.href,service,options);
const client=()=>createClient(endpoint.href,anon,options);
function ok(result,label){
  if(result.error)throw new Error(label+': '+result.error.message);
  return result.data;
}
const mode=process.argv.includes('--legacy-only')?'legacy':'full';
const sampleEmail=(role,place='mirador')=>role+'@'+place+'.example.invalid';
const snapshot=ok(await admin.auth.admin.listUsers({perPage:1000}),'cuentas sintéticas').users;
assert.ok(snapshot.every(user=>user.email?.endsWith('.example.invalid')),'Usa un stack vacío dedicado a esta demostración');
async function ensureAccount(email,meta){
  const existing=snapshot.find(user=>user.email===email);
  if(existing){
    ok(await admin.auth.admin.updateUserById(existing.id,{password}), 'actualizar acceso demo');
    return existing.id;
  }
  return ok(await admin.auth.admin.createUser({email,password,email_confirm:true,user_metadata:meta}), 'crear '+email).user.id;
}
async function legacyProfile(id){
  return ok(await admin.from('profiles').select('id,junta_id,household_id').eq('id',id).single(),'leer perfil sintético');
}
const meta=(name,rut,address)=>({name,rut,address,phone:'56900000000'});
async function createJunta(place,title,n,street){
  const email=sampleEmail('presidencia',place);
  const account=await ensureAccount(email,{...meta('Rocío de '+title,'9901000'+n+'1',street),
    junta_action:'create',junta_name:title,junta_region:'Metropolitana',junta_comuna:'Santiago',subscription_plan:'juntapp_web'});
  const profile=await legacyProfile(account);
  const org=ok(await admin.from('juntas').update({name:title,slug:place+'-demo',subscription_status:'authorized',monthly_due_amount:4500,
    activated_at:new Date().toISOString()}).eq('id',profile.junta_id).select('invite_code').single(),'activar junta demo');
  return {place,title,account,email,code:org.invite_code,...profile};
}

async function neighbor(org,{role,name,rut,address,position}){
  const email=sampleEmail(role,org.place);
  if(!snapshot.some(user=>user.email===email)){
    ok(await admin.from('member_invitations').insert({junta_id:org.junta_id,email,rut,created_by:org.account}), 'autorizar invitación');
  }
  const account=await ensureAccount(email,{...meta(name,rut,address),junta_action:'join',invite_code:org.code});
  if(position)ok(await admin.from('profiles').update({role:'dirigente',board_position:position}).eq('id',account),'cargo histórico');
  return await legacyProfile(account);
}
const mirador=await createJunta('mirador','Junta Vecinal El Mirador',1,'Pasaje Los Arrayanes 72');
const estero=await createJunta('estero','Junta Vecinal El Estero',2,'Pasaje Los Juncos 17');
const secret=await neighbor(mirador,{role:'secretaria',name:'Oriana de la Ficha',rut:'990100131',address:'Avenida Mirador 18',position:'secretario'});
const treasurer=await neighbor(mirador,{role:'tesoreria',name:'Nicolás de la Caja',rut:'990100141',address:'Pasaje Los Arrayanes 72',position:'tesorero'});
await neighbor(mirador,{role:'vocalia',name:'Inés de la Agenda',rut:'990100151',address:'Calle La Huerta 21',position:'dirigente'});
await neighbor(mirador,{role:'vecino',name:'Camilo del Pasaje',rut:'990100161',address:'Pasaje Los Arrayanes 72'});
const archived=await neighbor(mirador,{role:'historico',name:'Leonor de la Memoria',rut:'990100171',address:'Avenida Mirador 18'});
if(mode==='legacy'){
  ok(await admin.from('profiles').update({membership_status:'inactive',inactive_at:'2026-06-10T14:00:00Z',inactive_reason:'Traslado fuera del sector'}).eq('id',archived.id),'baja histórica');
  console.log('LEGACY_DEMO_READY juntas=2 perfiles=7');
  process.exit(0);
}

const president=client();
ok(await president.auth.signInWithPassword({email:mirador.email,password}),'ingresar como Presidencia');
const estate=client();
ok(await estate.auth.signInWithPassword({email:estero.email,password}),'ingresar como segunda junta');
ok(await admin.rpc('directory_backfill'),'vincular perfiles históricos con el padrón');
const independentEmail=sampleEmail('apoyo');
const independent=snapshot.find(account=>account.email===independentEmail)?.id
  ?? ok(await createIndependentDemoAccount(admin,{
    email:independentEmail,password,juntaId:mirador.junta_id,name:'Cuenta de apoyo de El Mirador',
  }), 'aprovisionar cuenta de directiva sin afiliación').user.id;
const independentGrants=ok(await president.from('junta_mandates').select('id').eq('junta_id',mirador.junta_id)
  .eq('account_id',independent).is('revoked_at',null),'consultar mandato sin afiliación');
if (!independentGrants.length) ok(await president.rpc('change_junta_mandate',{
  p_junta:mirador.junta_id,p_account:independent,p_position:'dirigente',
}),'asignar mandato sin afiliación');

async function createSocio(fields){
  const existing=await president.rpc('directory_page',{p_junta:mirador.junta_id,p_kind:'members',p_query:fields.name,p_limit:20});
  if(ok(existing,'buscar socio').rows.some(row=>row.name===fields.name))return;
  ok(await president.rpc('directory_save_member',{p_junta:mirador.junta_id,p_id:null,p_fields:fields}),'inscripción sin credenciales');
}
async function createHome(address,unit){
  const result=ok(await president.rpc('directory_page',{p_junta:mirador.junta_id,p_kind:'homes',p_query:address,p_limit:25}),'buscar domicilio');
  let home=result.rows.find(row=>row.address_line===address&&row.unit===unit)?.id;
  if(!home)home=ok(await president.rpc('directory_save_household',{p_junta:mirador.junta_id,p_id:null,p_address:address,p_unit:unit}),'alta de domicilio');
  return home;
}
const unoccupied=await createHome('Pasaje Senderito 45','B');
const adjoining=await createHome('Pasaje Senderito 45','A');
await createHome('Camino a la Plazuela 302',null);
await createSocio({name:'Mila del Sendero',registration_number:'014',joined_on:'2026-04-12',household_id:adjoining});
await createSocio({name:'Simón de los Brotes',registration_number:'015',joined_on:'2026-05-17',household_id:mirador.household_id});
await createSocio({name:'Javiera de las Semillas',registration_number:'016',joined_on:'2026-07-09',household_id:secret.household_id});
await createSocio({name:'Tomás del Cerro',registration_number:'018',joined_on:'2026-08-02'});
const historicalPerson=ok(await president.rpc('directory_page',{p_junta:mirador.junta_id,p_kind:'members',p_query:'Leonor de la Memoria'}),'buscar histórico').rows[0];
if(historicalPerson&&!historicalPerson.ended_at)ok(await president.rpc('directory_end_membership',{p_junta:mirador.junta_id,p_id:historicalPerson.id,p_reason:'Traslado fuera del sector'}),'baja histórica');
ok(await admin.from('households').update({created_at:'2026-03-01T12:00:00Z'}).in('id',[mirador.household_id,secret.household_id]),'fecha de demostración');

function monthOffset(offset){
  const ym=new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',timeZone:'America/Santiago'}).format(new Date());
  const date=new Date(ym+'-01T12:00:00Z');date.setUTCMonth(date.getUTCMonth()+offset);
  return date.toISOString().slice(0,10);
}
const cash=createClient(endpoint.href,service,{...options,global:{headers:{'x-juntapp-audit-actor':treasurer.id}}});
for(const offset of [-1,-3]){
  const period=monthOffset(offset);
  const existing=ok(await admin.from('member_dues').select('id').eq('household_id',mirador.household_id).eq('period',period).maybeSingle(),'cuota histórica existente');
  if(!existing)ok(await cash.rpc('record_manual_due_payment_batch',{p_junta_id:mirador.junta_id,p_household_id:mirador.household_id,
    p_periods:[period],p_method:'cash',p_actor:treasurer.id}),'asiento manual demo');
}
for(const offset of [-2,0]){
  const period=monthOffset(offset);
  const existing=ok(await admin.from('member_dues').select('id').eq('household_id',mirador.household_id).eq('period',period).maybeSingle(),'cuota pendiente existente');
  if(!existing)ok(await admin.from('member_dues').insert({household_id:mirador.household_id,junta_id:mirador.junta_id,profile_id:treasurer.id,period,amount:4500,status:'pending'}),'cuota pendiente demo');
}

const cover=await readFile(new URL('../public/marketing/email/comunidad-juntapp.jpg',import.meta.url));
const gallery=await readFile(new URL('../public/marketing/email/participacion-juntapp.jpg',import.meta.url));
const photo=(org,name)=>'/api/portal/media/'+org.junta_id+'/'+name;
for(const [org,portalClient] of [[mirador,president],[estero,estate]]){
  for(const [name,bytes] of [['portada-demo.jpg',cover],['actividad-demo.jpg',gallery],['borrador-demo.jpg',gallery]]){
    const upload=await admin.storage.from('website-media').upload(org.junta_id+'/'+name,bytes,{upsert:true,contentType:'image/jpeg'});
    ok(upload,'foto demo privada');
  }
  ok(await portalClient.from('website_pages').upsert({junta_id:org.junta_id,published:true,template:'editorial',
    content:{title:org.place==='mirador'?'Un barrio que se encuentra':'Bienvenidos a El Estero',
      subtitle:'Noticias, actividades y cuentas claras para las familias de nuestra junta.',
      aboutTitle:'Somos El '+(org.place==='mirador'?'Mirador':'Estero'),about:'Organizamos actividades comunitarias, cuidamos nuestros espacios y acercamos información útil a quienes viven en el sector.',
      address:'Sede comunitaria · Pasaje Los Arrayanes',contactTitle:'Hablemos en la sede',
      contact:'Martes y jueves de 18:00 a 20:00. Te orientamos sobre actividades, inscripción y cuotas.',
      servicesTitle:'Trabajamos en comunidad',services:['Huerto comunitario','Apoyo a familias','Recuperación de espacios'],
      newsTitle:'Noticias y comunicados',news:'Entérate de lo que estamos haciendo en el barrio.',
      newsItems:[{id:'1',title:'La sede abre sus puertas los jueves',summary:'Acércate a actualizar tus datos o a conversar con la directiva.',date:'2026-12-10',category:'Comunicado',image:photo(org,'actividad-demo.jpg')},
      {id:'2',title:'Entrega del resumen de caja',summary:'Ya puedes revisar el resumen de ingresos y egresos en Transparencia.',date:'2026-12-08',category:'Transparencia',image:''}]},
    theme:{primary:'#031636',accent:'#ff6b00',background:'#fffaf0',text:'#172033'},logo_url:null,hero_image_url:photo(org,'portada-demo.jpg'),
    draft_hero_image_url:photo(org,'borrador-demo.jpg'),
    draft_content:{title:'SOLO PARA EDICIÓN',newsItems:[{title:'Borrador privado',summary:'Nota interna pendiente de revisión.',image:photo(org,'borrador-demo.jpg')}]},
    gallery:[photo(org,'actividad-demo.jpg')]}),'publicar versión de ejemplo');
}

function tinyPdf(text){
  const payload='BT /F1 18 Tf 72 700 Td ('+text+') Tj ET';
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+payload.length+' >>\nstream\n'+payload+'\nendstream'];
  let contents='%PDF-1.4\n';const offsets=[0];
  for(const [index,object] of objects.entries()){offsets.push(contents.length);contents+=(index+1)+' 0 obj\n'+object+'\nendobj\n';}
  const xref=contents.length; contents+='xref\n0 6\n0000000000 65535 f \n'+offsets.slice(1).map(offset=>String(offset).padStart(10,'0')+' 00000 n \n').join('');
  return Buffer.from(contents+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n');
}
const publicFile=mirador.junta_id+'/88888888-8888-4888-8888-888888888801.pdf';
const draftFile=mirador.junta_id+'/88888888-8888-4888-8888-888888888802.pdf';
const recordFile=mirador.junta_id+'/acta-interna-demo.pdf';
for(const [bucket,file,title] of [['portal-docs',publicFile,'Resumen demo de tesoreria'],['portal-docs',draftFile,'Borrador reservado demo'],['transparency_reports',recordFile,'Acta interna ficticia']]){
  ok(await admin.storage.from(bucket).upload(file,tinyPdf(title),{contentType:'application/pdf',upsert:true}),'documento sintético');
}
const entries=[
  ['activity','Jornada del huerto comunitario','Nos encontramos en la sede para trasplantar almácigos y compartir herramientas.','2026-12-20',null,true],
  ['activity','Taller de memoria del barrio','Trae un recuerdo o una fotografía. Inscripción presencial en la sede.','2027-01-09',null,true],
  ['benefit','Orientación municipal en la sede','Consulta los requisitos y próximos horarios directamente en la sede.',null,null,true],
  ['board','Presidencia, Secretaría y Tesorería','Atención de directiva en horario de sede. Deja tus consultas en el libro de atención.',null,null,true],
  ['transparency','Resumen mensual de tesorería','Documento ilustrativo de ingresos y egresos del barrio.',null,publicFile,true],
  ['transparency','BORRADOR DE RENDICIÓN RESERVADA','Archivo de ejemplo que nunca debe aparecer en el portal.',null,draftFile,false],
];
for(const [i,[kind,title,body,event_on,document_path,published]] of entries.entries())
  ok(await president.from('portal_entries').upsert({id:'11110000-1111-4111-8111-11111111111'+i,junta_id:mirador.junta_id,kind,title,body,event_on,document_path,published}),'contenido del portal');

const passClient=await client();
ok(await passClient.auth.signInWithPassword({email:sampleEmail('tesoreria'),password}),'ingresar como Tesorería');
const issued={};
for(const accessMode of ['current','pending']){
  const codes=[];
  for(let sequence=0;sequence<2;sequence++){
    const raw=randomBytes(32).toString('base64url');
    ok(await passClient.rpc('manage_pay_pass',{p_junta:mirador.junta_id,p_household:mirador.household_id,p_operation:'issue',p_mode:accessMode,
      p_digest:createHash('sha256').update(raw).digest('hex'),p_temporary:false}),'QR de ensayo');
    codes.push(raw);
  }
  issued[accessMode]={revoked:codes[0],valid:codes[1]};
}
assert.ok(unoccupied);
const fixture={org:mirador,other:estero,homes:{unoccupied,adjoining},tokens:issued,email:{secretary:sampleEmail('secretaria'),treasurer:sampleEmail('tesoreria'),neighbor:sampleEmail('vecino')}};
if(process.env.JUNTAPP_DEMO_FIXTURE){
  const {writeFile}=await import('node:fs/promises');
  await writeFile(process.env.JUNTAPP_DEMO_FIXTURE,JSON.stringify(fixture),{mode:0o600});
}
console.log('DEMO_V2_READY: 2 juntas, 8 cuentas sintéticas, padrón independiente, caja y credenciales de ensayo.');
