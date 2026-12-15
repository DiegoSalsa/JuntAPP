import { NextRequest,NextResponse } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { downloadDuesReceipt,duesReceiptFields } from '@/lib/dues-receipt-pdf';
import { qrDemoEnabled } from '@/lib/junta-v2';

const input=z.object({junta:z.uuid(),due:z.uuid()});
const record=duesReceiptFields.pick({junta:true,address:true,amount:true}).extend({
  paid_at:duesReceiptFields.shape.confirmedAt,
  periods:z.array(z.object({period:z.iso.date()})).min(1).max(12),
  provider_reference:duesReceiptFields.shape.reference.nullable(),
  transaction_id:z.number().int().positive(),
  guest_review:z.boolean().optional(),
});
const headers={'cache-control':'private, no-store'};
const notFound=()=>NextResponse.json({error:'Comprobante no disponible.'},{status:404,headers});

export async function GET(request:NextRequest) {
  const query=request.nextUrl.searchParams;
  const parsed=input.safeParse({junta:query.get('junta'),due:query.get('due')});
  if(!parsed.success) return notFound();
  const client=await createClient();
  const {data:{user}}=await client.auth.getUser();
  if(!user) return NextResponse.json({error:'Sesión requerida.'},{status:401,headers});
  // This RPC checks finance.read for the exact junta and excludes unsupported payment origins.
  const {data}=await client.rpc('pilot_treasury_receipt',{p_junta:parsed.data.junta,p_due:parsed.data.due});
  const receipt=record.safeParse(data);
  if(!receipt.success || receipt.data.guest_review) return notFound();
  const doc=receipt.data;
  return downloadDuesReceipt({
    junta:doc.junta,address:doc.address,amount:doc.amount,confirmedAt:doc.paid_at,
    periods:doc.periods.map(({period})=>period),reference:doc.provider_reference??'Movimiento '+doc.transaction_id,
    test:qrDemoEnabled()||process.env.JUNTAPP_DEPLOYMENT_ENV==='staging'||!!doc.provider_reference?.startsWith('sandbox-juntapp-'),
  },parsed.data.due);
}
