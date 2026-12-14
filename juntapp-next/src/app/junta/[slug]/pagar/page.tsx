import BrandLogo from '@/components/brand/BrandLogo';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import type { Metadata } from 'next';
import { createClient } from '@/lib/supabase/server';
import { qrDemoEnabled } from '@/lib/junta-v2';
import PayDemo from '@/components/website/PayDemo';
import './pagar.css';

export const metadata: Metadata = {title:'Pagar cuota · JuntAPP',robots:{index:false,follow:false},referrer:'no-referrer'};

export default async function PagarPage({params}:{params:Promise<{slug:string}>}) {
  const {slug} = await params;
  if (!/^[a-z0-9-]{1,120}$/.test(slug)) notFound();
  const client = await createClient();
  const {data:website} = await client.rpc('get_public_website',{p_slug:slug});
  if (!website) notFound();
  const demo = qrDemoEnabled();

  return <main className="pay-demo"><article>
    <div className="pay-top"><BrandLogo className="pay-logo" /><Link href={'/junta/'+slug} className="pay-back">← Volver a la junta</Link></div>
    <header><p>{website.name}</p><h1>Pagar cuota</h1>{demo&&<p className="pay-demo-label">Demostración sin cobros</p>}</header>
    {demo ? <PayDemo slug={slug}/> : <p>El pago en línea aún no está habilitado para esta junta.</p>}
  </article></main>;
}
