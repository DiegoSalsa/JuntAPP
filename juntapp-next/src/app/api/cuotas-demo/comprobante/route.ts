import { createHash,randomBytes } from 'node:crypto';
import { NextRequest,NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/admin';
import { qrDemoSameOrigin } from '@/lib/junta-v2';
import { rateLimit } from '@/lib/rate-limit';
import { requestClientKey } from '@/lib/request-client-key';

const headers = { 'cache-control':'private, no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff' };
const slug = z.string().regex(/^[a-z0-9-]{1,120}$/);
const token = z.string().regex(/^[a-zA-Z0-9_-]{43}$/);
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const signature = z.discriminatedUnion('action',[
  z.object({ action:z.literal('issue'),slug,operation:z.uuid() }),
  z.object({ action:z.literal('recover'),slug,token }),
]);
const payload = z.object({
  operation:z.uuid(),state:z.literal('approved'),provider:z.enum(['simulated','mp_sandbox','mp_live']).default('simulated'),
  receipt:z.object({ reference:z.string().regex(/^[a-zA-Z0-9-]{1,100}$/),confirmedAt:z.iso.datetime({offset:true}),
    periods:z.array(z.iso.date()).min(1).max(12),amount:z.number().int().positive() }),
});
const notFound = () => NextResponse.json({ error:'No encontramos un comprobante vigente para esta operación.' },{ status:404,headers });
const limited = () => NextResponse.json({ error:'Espera un momento y vuelve a intentar.' },{ status:429,headers });
const cookieName = 'juntapp_pago_recibos';

function download(data: unknown) {
  const parsed=payload.safeParse(data);
  if(!parsed.success) return notFound();
  const { operation,provider,receipt }=parsed.data;
  const date=new Intl.DateTimeFormat('es-CL',{dateStyle:'long',timeStyle:'short',timeZone:'America/Santiago'}).format(new Date(receipt.confirmedAt));
  const price=new Intl.NumberFormat('es-CL',{style:'currency',currency:'CLP'}).format(receipt.amount);
  const periodFormat=new Intl.DateTimeFormat('es-CL',{month:'long',year:'numeric',timeZone:'UTC'});
  const months=receipt.periods.map(value=>periodFormat.format(new Date(value))).join(', ');
  const label=provider==='mp_live'?'Comprobante de pago':'Comprobante de prueba';
  const html=`<!doctype html><html lang="es"><meta charset="utf-8"><title>${label} · JuntAPP</title>
<style>body{font-family:system-ui,sans-serif;max-width:38rem;margin:3rem auto;padding:0 1rem;color:#14263c}dt{font-weight:600;margin-top:1rem}dd{margin:0;overflow-wrap:anywhere}</style>
<main><h1>${label}</h1><p>JuntAPP · Cuotas vecinales</p><dl><dt>Monto acreditado</dt><dd>${price}</dd>
<dt>Períodos</dt><dd>${months}</dd><dt>Fecha de confirmación en Chile</dt><dd>${date}</dd>
<dt>Referencia</dt><dd>${receipt.reference}</dd><dt>Operación</dt><dd>${operation}</dd></dl></main></html>`;
  return new Response(html,{headers:{...headers,'content-type':'text/html; charset=utf-8',
    'content-disposition':`attachment; filename="comprobante-juntapp-${operation}.html"`,
    'content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; sandbox" }});
}

export async function GET(request: NextRequest) {
  const params=request.nextUrl.searchParams;
  const parsed=signature.safeParse({action:'issue',slug:params.get('slug'),operation:params.get('operacion')});
  const receipt=token.safeParse(request.cookies.get(cookieName)?.value);
  if(!parsed.success||parsed.data.action!=='issue'||!receipt.success) return notFound();
  const key=digest(receipt.data);
  if(!(await rateLimit('guest:receipt-download:'+key,15,60_000)).allowed) return limited();
  const {data}=await createAdminClient().rpc('guest_checkout_status',{
    p_slug:parsed.data.slug,p_operation:parsed.data.operation,p_receipt:key,
  });
  return download(data);
}

export async function POST(request: NextRequest) {
  const origin=request.headers.get('origin');
  if(!qrDemoSameOrigin(request) && (!origin || origin!==request.nextUrl.origin)) return notFound();
  const parsed=signature.safeParse(await request.json().catch(()=>null));
  if(!parsed.success) return notFound();
  const { data: input }=parsed;
  if(!(await rateLimit('guest:receipt:'+digest(requestClientKey(request)),20,60_000)).allowed) return limited();
  const client=createAdminClient();
  if(input.action==='recover') {
    const {data}=await client.rpc('guest_read_receipt_download',{p_slug:input.slug,p_token:digest(input.token)});
    return download(data);
  }
  const receipt=token.safeParse(request.cookies.get(cookieName)?.value);
  if(!receipt.success) return notFound();
  const browser=digest(receipt.data);
  if(!(await rateLimit('guest:receipt-issue:'+browser,8,60_000)).allowed) return limited();
  const recovery=randomBytes(32).toString('base64url');
  const {data}=await client.rpc('guest_create_receipt_download',{
    p_slug:input.slug,p_receipt:browser,p_operation:input.operation,p_token:digest(recovery),
  });
  return data===true?NextResponse.json({token:recovery},{headers}):notFound();
}
