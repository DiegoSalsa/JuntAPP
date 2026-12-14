import { notFound } from 'next/navigation';
import Link from 'next/link';
import type { Metadata } from 'next';
import { qrDemoEnabled } from '@/lib/junta-v2';
import PayDemo from '@/components/website/PayDemo';
import './pagar.css';

export const metadata: Metadata={title:'Consulta de cuotas · JuntAPP',robots:{index:false,follow:false},referrer:'no-referrer'};

export default async function PagarPage({params}:{params:Promise<{slug:string}>}){
  const {slug}=await params;
  if(!/^[a-z0-9-]{1,120}$/.test(slug))notFound();
  return <main className="pay-demo"><article>
    <Link href={'/junta/'+slug} className="pay-back">← Volver a la junta</Link>
    <header><p>JuntAPP · Cuotas vecinales</p><h1>Consulta de cuotas</h1><p>Demostración. Aquí no se solicita dinero ni se registra un pago.</p></header>
    {qrDemoEnabled()?<PayDemo slug={slug}/>:<p>El pago mediante QR estará disponible tras la validación con la junta.</p>}
  </article></main>;
}
