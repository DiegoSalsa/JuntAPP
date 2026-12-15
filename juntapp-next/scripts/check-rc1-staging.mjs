import assert from 'node:assert/strict';

function projectRef(value) {
  assert.match(value??'',/^[a-z0-9]{20}$/,'Identifica el proyecto Supabase con su referencia de 20 caracteres.');
  return value;
}

function parseOrigin(value,label) {
  try { return new URL(value); }
  catch { throw new Error(label+' no tiene un formato válido.'); }
}

function preflight(env) {
  assert.equal(env.JUNTAPP_DEPLOYMENT_ENV,'staging','Declara el destino staging.');
  const staging=projectRef(env.JUNTAPP_STAGING_PROJECT_REF);
  const production=projectRef(env.JUNTAPP_PRODUCTION_PROJECT_REF);
  assert.notEqual(staging,production,'Staging y producción deben tener referencias distintas.');
  const api=env.NEXT_PUBLIC_SUPABASE_URL;
  assert.equal(api,'https://'+staging+'.supabase.co','La API no pertenece al proyecto de staging.');
  const site=parseOrigin(env.NEXT_PUBLIC_APP_URL,'El origen de staging');
  const deployed=parseOrigin(env.JUNTAPP_PRODUCTION_ORIGIN,'El origen productivo de referencia');
  assert.equal(site.protocol,'https:','Staging requiere HTTPS.');
  assert.equal(site.href,site.origin+'/','La URL de la aplicación debe ser un origen.');
  assert.notEqual(site.origin,deployed.origin,'Selecciona un origen distinto del sitio productivo.');

  if(env.JUNTAPP_STAGING_DATABASE_URL) {
    const db=parseOrigin(env.JUNTAPP_STAGING_DATABASE_URL,'La conexión PostgreSQL');
    const dedicated=db.hostname==='db.'+staging+'.supabase.co';
    const pool=db.hostname.endsWith('.pooler.supabase.com')&&db.username.endsWith('.'+staging);
    assert.ok(['postgresql:','postgres:'].includes(db.protocol)&&(dedicated||pool),
      'La conexión PostgreSQL no corresponde al proyecto de staging.');
  }

  for (const key of ['JUNTAPP_GUEST_MP_LIVE','JUNTAPP_GUEST_MP_LIVE_ORIGIN','JUNTAPP_GUEST_MP_LIVE_SUPABASE_ORIGIN',
    'JUNTAPP_GUEST_MP_LIVE_WEBHOOK_SECRET','MERCADOPAGO_ACCESS_TOKEN','MERCADOPAGO_RECONCILIATION_TOKEN',
    'MERCADOPAGO_CLIENT_SECRET','MERCADOPAGO_CREDENTIALS_ENCRYPTION_KEY','MERCADOPAGO_WEBHOOK_SECRET','PAYMENT_WEBHOOK_SECRET',
    'NEXT_PUBLIC_MERCADOPAGO_PUBLIC_KEY','RESEND_API_KEY','WEB_PUSH_VAPID_PRIVATE_KEY','WEB_PUSH_VAPID_SEED']) {
    assert.ok(!env[key],'Retira '+key+' de la configuración de staging.');
  }
  assert.ok(env.NEXT_PUBLIC_SUPABASE_ANON_KEY&&env.SUPABASE_SERVICE_ROLE_KEY,'Faltan las claves del proyecto de staging.');
  // The project claim can be verified offline for legacy JWT keys. Opaque keys require the optional probe.
  for (const key of [env.NEXT_PUBLIC_SUPABASE_ANON_KEY,env.SUPABASE_SERVICE_ROLE_KEY]) {
    if (key.split('.').length!==3) continue;
    const claims=JSON.parse(Buffer.from(key.split('.')[1],'base64url').toString('utf8'));
    assert.equal(claims.ref,staging,'La referencia de la clave no coincide con el proyecto de staging.');
  }
  if (env.JUNTAPP_GUEST_MP_SANDBOX==='1') {
    assert.equal(env.JUNTAPP_GUEST_MP_STAGING_SUPABASE_ORIGIN,api,'Declara el origen Supabase exacto de staging para sandbox.');
    assert.equal(env.JUNTAPP_GUEST_MP_ORIGIN,site.origin,'El retorno sandbox debe apuntar al origen de staging.');
    assert.ok(env.JUNTAPP_GUEST_MP_TEST_TOKEN?.startsWith('TEST-'),'Usa el token del vendedor de prueba.');
    assert.ok(/^\d+$/.test(env.JUNTAPP_GUEST_MP_TEST_MERCHANT??''),'Identifica al vendedor de prueba.');
    assert.ok((env.JUNTAPP_GUEST_MP_WEBHOOK_SECRET?.length??0)>=24,'Falta el secreto sandbox de webhook.');
    assert.match(env.JUNTAPP_GUEST_MP_SLUG??'',/^[a-z0-9-]{1,120}$/,'Identifica el portal sintético.');
  }
  return {api,staging};
}

if (process.argv.includes('--fixture-only')) {
  const ref='abcdefghijklmnopqrst';
  const sample={JUNTAPP_DEPLOYMENT_ENV:'staging',JUNTAPP_STAGING_PROJECT_REF:ref,JUNTAPP_PRODUCTION_PROJECT_REF:'tsrqponmlkjihgfedcba',
    NEXT_PUBLIC_SUPABASE_URL:'https://'+ref+'.supabase.co',NEXT_PUBLIC_APP_URL:'https://pilot.example.invalid',
    JUNTAPP_PRODUCTION_ORIGIN:'https://juntapp.example.invalid',
    NEXT_PUBLIC_SUPABASE_ANON_KEY:'fixture-local',SUPABASE_SERVICE_ROLE_KEY:'fixture-local'};
  assert.equal(preflight(sample).staging,ref);
  assert.throws(()=>preflight({...sample,JUNTAPP_PRODUCTION_PROJECT_REF:ref}));
  assert.throws(()=>preflight({...sample,NEXT_PUBLIC_SUPABASE_URL:'https://tsrqponmlkjihgfedcba.supabase.co'}));
  assert.throws(()=>preflight({...sample,MERCADOPAGO_ACCESS_TOKEN:'fixture-local'}));
  assert.throws(()=>preflight({...sample,JUNTAPP_STAGING_DATABASE_URL:'postgresql://postgres@db.ts rq.supabase.co/postgres'}));
  console.log('STAGING_PREFLIGHT_FIXTURES=PASSED production refs, database origin and provider isolation');
} else {
  const target=preflight(process.env);
  if(process.argv.includes('--probe')) {
    const headers={apikey:process.env.SUPABASE_SERVICE_ROLE_KEY};
    const response=await fetch(target.api+'/rest/v1/',{headers,redirect:'error',signal:AbortSignal.timeout(8_000)});
    assert.ok(response.ok,'La API de staging rechazó la credencial de servicio.');
    const publicApi=await fetch(target.api+'/auth/v1/settings',{
      headers:{apikey:process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY},redirect:'error',signal:AbortSignal.timeout(8_000),
    });
    assert.ok(publicApi.ok,'Auth de staging rechazó la clave pública.');
  }
  console.log('STAGING_PREFLIGHT=PASSED',target.staging,process.argv.includes('--probe')?'HTTP verified':'address and local configuration verified');
}
