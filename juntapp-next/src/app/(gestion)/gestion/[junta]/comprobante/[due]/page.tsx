import BrandLogo from '@/components/brand/BrandLogo';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { requireMandate, uuidPattern } from '@/lib/junta-v2';
import { currency, monthLabel } from '@/lib/pilot-treasury';
import PrintReceipt from '@/components/gestion/PrintReceipt';

type Receipt = {
  junta:string;address:string;amount:number;transaction_id:number;paid_at:string;source:'manual'|'mercadopago';
  method:string|null;provider_reference:string|null;periods:{period:string;amount:number}[]; guest_review?:boolean;
};
const methods:Record<string,string> = {cash:'Efectivo',transfer:'Transferencia',other:'Otro'};

export default async function ReceiptPage({ params }: {params:Promise<{junta:string;due:string}>}) {
  const {junta,due} = await params;
  await requireMandate(junta,'finance.read');
  if (!uuidPattern.test(due)) notFound();
  const client = await createClient();
  const {data,error} = await client.rpc('pilot_treasury_receipt',{p_junta:junta,p_due:due});
  if (error||!data) notFound();
  const doc = data as Receipt;
  const simulated = doc.provider_reference?.startsWith('sandbox-juntapp-');
  const date = new Intl.DateTimeFormat('es-CL',{dateStyle:'long',timeStyle:'short',timeZone:'America/Santiago'}).format(new Date(doc.paid_at));
  return <main className="g-chooser pilot-receipt"><BrandLogo className="g-chooser-logo" />
    <div className="g-tools-actions pilot-no-print"><Link href={'/gestion/'+junta+'?s=cuotas'}>Volver a Tesorería</Link>{!doc.guest_review&&<>
      <a className="g-button g-secondary" href={'/api/gestion/comprobante?'+new URLSearchParams({junta,due})}>Descargar comprobante</a>
      <PrintReceipt/>
    </>}</div>
    <section className="g-surface g-record">
      <div className="g-surface-head"><h1>{doc.guest_review?'Operación en revisión':'Comprobante de cuota'}</h1></div>
      {doc.guest_review&&<p role="status">Este movimiento tiene una diferencia del proveedor. <Link href={'/gestion/'+junta+'?s=cuotas&vista=conciliacion'}>Abrir conciliación</Link></p>}
      <p><strong>{doc.junta}</strong></p>
      <dl className="pilot-finance">
        <div><dt>Movimiento en JuntAPP</dt><dd>{doc.transaction_id}</dd></div>
        <div><dt>Domicilio</dt><dd>{doc.address}</dd></div>
        <div><dt>Fecha acreditada</dt><dd>{date}</dd></div>
        <div><dt>Medio</dt><dd>{doc.source==='mercadopago' ? (simulated ? 'Proveedor simulado' : 'Mercado Pago'):methods[doc.method??'']??'Pago manual'}</dd></div>
        {doc.provider_reference&&<div><dt>{simulated ? 'Referencia de prueba' : 'Referencia de Mercado Pago'}</dt><dd>{doc.provider_reference}</dd></div>}
      </dl>
      <div className="g-table-scroll"><table><thead><tr><th>Período</th><th>Monto</th></tr></thead>
        <tbody>{doc.periods.map(period=><tr key={period.period}><td>{monthLabel(period.period)}</td><td>{currency.format(period.amount)}</td></tr>)}</tbody>
        <tfoot><tr><th scope="row">{doc.guest_review?'Total registrado originalmente':'Total acreditado'}</th><td><strong>{currency.format(doc.amount)}</strong></td></tr></tfoot>
      </table></div>
    </section>
  </main>;
}
