import { NextResponse } from 'next/server';
import { acceptGuestProviderNotification,guestOnlinePortal,guestWebhookSecret,guestWebhookSlug } from '@/lib/guest-mp';
import { verifiedGuestDelivery } from '@/lib/guest-mp-contract';

export async function POST(request: Request) {
  const query=new URL(request.url).searchParams;
  const live=query.get('mode')==='live';
  const secret=guestWebhookSecret(live);
  if(!secret) return NextResponse.json({error:'Integración no disponible.'},{status:404});
  const id=query.get('data.id');
  if(!id||!verifiedGuestDelivery(secret,id,request.headers.get('x-request-id'),request.headers.get('x-signature'))) {
    return NextResponse.json({error:'Notificación no válida.'},{status:401});
  }
  const body=await request.json().catch(()=>null);
  const topic=body?.type==='payment'?'payment':body?.type==='topic_chargebacks_wh'?'chargeback':null;
  if(!topic || body?.live_mode!==live || (topic==='payment'&&body.data?.id!=null&&String(body.data.id)!==id)) {
    return NextResponse.json({received:true});
  }
  const slug=live?query.get('junta'):guestWebhookSlug();
  if(!slug) return NextResponse.json({error:'Integración no disponible.'},{status:404});
  try {
    const portal=await guestOnlinePortal(slug,false,live?'mp_live':'mp_sandbox');
    if(!portal) return NextResponse.json({error:'Integración no disponible.'},{status:404});
    await acceptGuestProviderNotification(portal,id,topic);
    return NextResponse.json({received:true});
  } catch {
    return NextResponse.json({error:'No pudimos verificar el pago.'},{status:503});
  }
}
