import { createHash,randomBytes } from 'node:crypto';
import { NextRequest,NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/admin';
import { qrDemoSameOrigin } from '@/lib/junta-v2';
import { rateLimit } from '@/lib/rate-limit';
import { requestClientKey } from '@/lib/request-client-key';
import { downloadDuesReceipt,duesReceiptFields } from '@/lib/dues-receipt-pdf';

const headers = { 'cache-control':'private, no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff' };
const slug = z.string().regex(/^[a-z0-9-]{1,120}$/);
const token = z.string().regex(/^[a-zA-Z0-9_-]{43}$/);
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const signature = z.discriminatedUnion('action',[
  z.object({ action:z.literal('issue'),slug,operation:z.uuid() }),
  z.object({ action:z.literal('recover'),slug,token }),
]);
const payload = z.object({
  operation:z.uuid(),provider:z.enum(['simulated','mp_sandbox','mp_live']),
  junta:duesReceiptFields.shape.junta,address:duesReceiptFields.shape.address,
  receipt:duesReceiptFields.pick({reference:true,confirmedAt:true,periods:true,amount:true}),
});
const notFound = () => NextResponse.json({ error:'No encontramos un comprobante vigente para esta operación.' },{ status:404,headers });
const limited = () => NextResponse.json({ error:'Espera un momento y vuelve a intentar.' },{ status:429,headers });
const cookieName = 'juntapp_pago_recibos';

function download(data: unknown) {
  const parsed=payload.safeParse(data);
  if(!parsed.success) return notFound();
  const {operation,provider,junta,address,receipt}=parsed.data;
  return downloadDuesReceipt({junta,address,...receipt,test:provider!=='mp_live'},operation);
}

export async function GET(request: NextRequest) {
  const params=request.nextUrl.searchParams;
  const parsed=signature.safeParse({action:'issue',slug:params.get('slug'),operation:params.get('operacion')});
  const receipt=token.safeParse(request.cookies.get(cookieName)?.value);
  if(!parsed.success||parsed.data.action!=='issue'||!receipt.success) return notFound();
  const key=digest(receipt.data);
  if(!(await rateLimit('guest:receipt-download:'+key,15,60_000)).allowed) return limited();
  const {data}=await createAdminClient().rpc('guest_receipt_document',{
    p_slug:parsed.data.slug,p_operation:parsed.data.operation,p_browser:key,p_recovery:null,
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
    const {data}=await client.rpc('guest_receipt_document',{
      p_slug:input.slug,p_operation:null,p_browser:null,p_recovery:digest(input.token),
    });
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
