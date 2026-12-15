import BrandLogo from '@/components/brand/BrandLogo';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import type { Metadata } from 'next';
import { createClient } from '@/lib/supabase/server';
import { guestLocalPortal, guestOnlinePortal } from '@/lib/guest-mp';
import PayDemo from '@/components/website/PayDemo';
import './pagar.css';

export const metadata: Metadata = {title:'Pagar cuota · JuntAPP',robots:{index:false,follow:false},referrer:'no-referrer'};

export default async function PagarPage({params}:{params:Promise<{slug:string}>}) {
  const {slug} = await params;
  if (!/^[a-z0-9-]{1,120}$/.test(slug)) notFound();
  const client = await createClient();
  const {data:website} = await client.rpc('get_public_website',{p_slug:slug});
  if (!website) notFound();
  const [demo,online]=await Promise.all([guestLocalPortal(slug),guestOnlinePortal(slug)]);
  const provider=demo?'simulated':online?.provider;

  return <main className="pay-demo"><article>
    <div className="pay-top"><BrandLogo className="pay-logo" /><Link href={'/junta/'+slug} className="pay-back">← Volver a la junta</Link></div>
    <header><p>{website.name}</p><h1>Pagar cuota</h1>{provider&&provider!=='mp_live'&&<p className="pay-demo-label">{demo?'Demostración sin cobros':'Mercado Pago en modo de prueba'}</p>}</header>
    <PayDemo slug={slug} provider={provider}/>
  </article></main>;
}
