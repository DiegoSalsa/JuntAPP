import { createHash, randomBytes } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/admin';
import { rateLimit } from '@/lib/rate-limit';
import { requestClientKey } from '@/lib/request-client-key';
import { qrDemoEnabled, qrDemoSameOrigin } from '@/lib/junta-v2';

const headers = {'cache-control':'private, no-store','referrer-policy':'no-referrer'};
const token = z.string().regex(/^[a-zA-Z0-9_-]{43}$/);
const slug = z.string().regex(/^[a-z0-9-]{1,120}$/);
const cookie = 'juntapp_demo_pago';
const digest = (value:string) => createHash('sha256').update(value).digest('hex');
const unavailable = (error='El acceso no está disponible. Vuelve a elegir tu domicilio.') => NextResponse.json({error},{status:404,headers});
const slowDown = () => NextResponse.json({error:'Espera un momento y vuelve a intentar.'},{status:429,headers});
const schema = z.discriminatedUnion('operation',[
  z.object({operation:z.literal('search'),slug,query:z.string().trim().min(3).max(120)}),
  z.object({operation:z.literal('address'),slug,address:z.string().trim().min(3).max(260)}),
  z.object({operation:z.literal('exchange'),slug,secret:token}),
  z.object({operation:z.literal('reset'),slug}),
  z.object({operation:z.literal('simulate'),slug,periods:z.array(z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])-01$/)).min(1).max(12)}),
]);

function setSession(request:NextRequest,response:NextResponse,session:string,maxAge:number) {
  response.cookies.set(cookie,session,{
    httpOnly:true,secure:request.nextUrl.protocol==='https:',sameSite:'strict',path:'/api/cuotas-demo',maxAge,
  });
  return response;
}

export async function GET(request:NextRequest) {
  const route = slug.safeParse(request.nextUrl.searchParams.get('slug'));
  const session = token.safeParse(request.cookies.get(cookie)?.value);
  if (!qrDemoEnabled() || !route.success || !session.success) return unavailable();
  if (!(await rateLimit('demo:quote:'+digest(session.data),30,60000)).allowed) return slowDown();
  const {data,error} = await createAdminClient().rpc('pay_pass_quote',{p_slug:route.data,p_session:digest(session.data)});
  return error || !data ? unavailable() : NextResponse.json(data,{headers});
}

export async function POST(request:NextRequest) {
  if (!qrDemoEnabled() || !qrDemoSameOrigin(request)) return unavailable();
  const parsed = schema.safeParse(await request.json().catch(()=>null));
  if (!parsed.success) return unavailable();
  const input = parsed.data;
  if (input.operation==='reset') return setSession(request,NextResponse.json({ok:true},{headers}),'',0);
  const client = createAdminClient();

  if (input.operation==='search') {
    if (!(await rateLimit('demo:address-search:'+requestClientKey(request),50,60000)).allowed) return slowDown();
    const {data,error} = await client.rpc('search_pay_addresses',{p_slug:input.slug,p_query:input.query});
    if (error) return unavailable('No pudimos buscar direcciones. Vuelve a intentar.');
    return NextResponse.json({addresses:(data ?? []).map((row:{address:string})=>row.address)},{headers});
  }

  if (input.operation==='exchange' || input.operation==='address') {
    if (!(await rateLimit('demo:redeem:'+requestClientKey(request),30,60000)).allowed) return slowDown();
    const session = randomBytes(32).toString('base64url');
    const args = {p_slug:input.slug,p_session:digest(session)};
    if (input.operation==='exchange') {
      const key = digest(input.secret);
      if (!(await rateLimit('demo:code:'+key,15,60000)).allowed) return slowDown();
      const {data,error} = await client.rpc('exchange_pay_pass',{...args,p_digest:key});
      if (error || data!==true) return unavailable('El acceso no está disponible. Pide un enlace vigente a tu junta.');
    } else {
      const {data,error} = await client.rpc('open_pay_address',{...args,p_address:input.address});
      if (error || data!==true) return unavailable('La dirección no está disponible. Vuelve a buscarla.');
    }
    const quote = await client.rpc('pay_pass_quote',args);
    if (quote.error || !quote.data) return unavailable();
    return setSession(request,NextResponse.json(quote.data,{headers}),session,900);
  }

  const session = token.safeParse(request.cookies.get(cookie)?.value);
  if (!session.success) return unavailable();
  if (!(await rateLimit('demo:simulate:'+digest(session.data),10,60000)).allowed) return slowDown();
  const {data,error} = await client.rpc('pay_pass_quote',{p_slug:input.slug,p_session:digest(session.data),p_periods:input.periods});
  if (error?.code==='22023') return NextResponse.json({error:'La selección cambió. Consulta otra vez los períodos.'},{status:409,headers});
  return error || !data ? unavailable() : NextResponse.json(data,{headers});
}
