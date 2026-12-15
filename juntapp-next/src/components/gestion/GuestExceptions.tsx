import { createClient } from '@/lib/supabase/server';

type Issue = { operation:string;state:string|null;outcome:string|null;checked_at:string|null;next_attempt_at:string;amount:number };
const labels:Record<string,string>={
  partial_refund:'Reembolso parcial',charged_back:'Contracargo',unapplied:'Pago recibido sin aplicar',
  provider_exception:'Revisión del proveedor',credential_unavailable:'Conexión del comercio no disponible',
  provider_error:'Error temporal del proveedor',invalid_response:'Respuesta del proveedor sin verificar',
  timeout:'Tiempo de consulta agotado',verified:'Consulta verificada',waiting:'En espera',
};
const date=new Intl.DateTimeFormat('es-CL',{dateStyle:'short',timeStyle:'short',timeZone:'America/Santiago'});
const amount=new Intl.NumberFormat('es-CL',{style:'currency',currency:'CLP'});

export default async function GuestExceptions({junta}:{junta:string}) {
  const client=await createClient();
  const {data,error}=await client.rpc('guest_reconciliation_issues',{p_junta:junta});
  const issues=(data??[]) as Issue[];
  return <section className="g-surface">
    <div className="g-surface-head"><h2>Operaciones por revisar</h2></div>
    {error ? <p role="alert" className="g-alert">No se pudieron consultar las operaciones.</p>
      : !issues.length ? <p className="g-empty">No hay excepciones de pagos invitados.</p> : <div className="g-table-scroll"><table>
        <thead><tr><th scope="col">Operación</th><th scope="col">Estado</th><th scope="col">Monto</th>
          <th scope="col">Última consulta</th><th scope="col">Próximo intento</th></tr></thead>
        <tbody>{issues.map(issue=>{
          const reasons=[...new Set([labels[issue.state??''],labels[issue.outcome??'']].filter(Boolean))];
          return <tr key={issue.operation}><td>{issue.operation}</td><td>{reasons.join(' · ')}</td>
            <td>{amount.format(issue.amount)}</td><td>{issue.checked_at?date.format(new Date(issue.checked_at)):'Pendiente'}</td>
            <td>{date.format(new Date(issue.next_attempt_at))}</td></tr>;
        })}</tbody>
      </table></div>}
  </section>;
}
