import { createHash, randomBytes } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/admin';
import { rateLimit } from '@/lib/rate-limit';
import { requestClientKey } from '@/lib/request-client-key';
import { qrDemoEnabled, qrDemoSameOrigin } from '@/lib/junta-v2';

const headers={'cache-control':'private, no-store','referrer-policy':'no-referrer'};
const token=z.string().regex(/^[a-zA-Z0-9_-]{43}$/);
const slug=z.string().regex(/^[a-z0-9-]{1,120}$/);
const cookie='juntapp_demo_pago';
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const unavailable=()=>NextResponse.json({error:'El acceso no está disponible. Pide un enlace vigente a tu junta.'},{status:404,headers});
const schema=z.discriminatedUnion('operation',[
  z.object({operation:z.literal('exchange'),slug,secret:token}),
  z.object({operation:z.literal('simulate'),slug,periods:z.array(z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])-01$/)).min(1).max(12)}),
]);

export async function GET(request:NextRequest){
  const route=slug.safeParse(request.nextUrl.searchParams.get('slug'));
  const session=token.safeParse(request.cookies.get(cookie)?.value);
  if(!qrDemoEnabled()||!route.success||!session.success)return unavailable();
  if(!(await rateLimit('demo:quote:'+digest(session.data),30,60000)).allowed)return NextResponse.json({error:'Espera un momento.'},{status:429,headers});
  const {data,error}=await createAdminClient().rpc('pay_pass_quote',{p_slug:route.data,p_session:digest(session.data)});
  return error||!data?unavailable():NextResponse.json(data,{headers});
}

export async function POST(request:NextRequest){
  if(!qrDemoEnabled()||!qrDemoSameOrigin(request))return unavailable();
  const input=schema.safeParse(await request.json().catch(()=>null));
  if(!input.success)return unavailable();
  const client=createAdminClient();
  if(input.data.operation==='exchange'){
    if(!(await rateLimit('demo:redeem:'+requestClientKey(request),30,60000)).allowed)return NextResponse.json({error:'Espera un momento.'},{status:429,headers});
    const key=digest(input.data.secret);
    if(!(await rateLimit('demo:code:'+key,15,60000)).allowed)return NextResponse.json({error:'Espera un momento.'},{status:429,headers});
    const session=randomBytes(32).toString('base64url');
    const {data,error}=await client.rpc('exchange_pay_pass',{p_slug:input.data.slug,p_digest:key,p_session:digest(session)});
    if(error||data!==true)return unavailable();
    const response=NextResponse.json({ok:true},{headers});
    response.cookies.set(cookie,session,{httpOnly:true,secure:request.nextUrl.protocol==='https:',sameSite:'strict',path:'/api/cuotas-demo',maxAge:900});
    return response;
  }
  const session=token.safeParse(request.cookies.get(cookie)?.value);
  if(!session.success)return unavailable();
  if(!(await rateLimit('demo:simulate:'+digest(session.data),10,60000)).allowed)return NextResponse.json({error:'Espera un momento.'},{status:429,headers});
  const {data,error}=await client.rpc('pay_pass_quote',{p_slug:input.data.slug,p_session:digest(session.data),p_periods:input.data.periods});
  if(error?.code==='22023')return NextResponse.json({error:'La selección cambió. Consulta otra vez los períodos.'},{status:409,headers});
  return error||!data?unavailable():NextResponse.json(data,{headers});
}
