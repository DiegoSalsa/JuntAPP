import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { ledgerFilters, ledgerParams, ledgerSearch } from '@/lib/junta-ledger';
import { currency } from '@/lib/pilot-treasury';
import { saveCashReport } from '@/app/(gestion)/gestion/[junta]/office-actions';
import ActionForm from './ActionForm';
import PrintReceipt from './PrintReceipt';

export default async function OfficeReports({junta,id,canWrite,canExport}:{junta:string;id:string|null;canWrite:boolean;canExport:boolean}){
  const client=await createClient();
  const fields='id,title,starts_on,ends_on,include_movements,notes';
  const root='/gestion/'+junta+'?s=cuotas&vista=rendiciones';
  const list=await client.from('office_cash_report_drafts').select(fields).eq('junta_id',junta).order('created_at',{ascending:false}).limit(50);
  if(list.error) return <p className="g-alert" role="alert">No se pudieron abrir las rendiciones.</p>;
  const draft=list.data.find(row=>row.id===id);
  const filters=ledgerFilters({desde:draft?.starts_on,hasta:draft?.ends_on});
  const [summary,detail]=draft?await Promise.all([
    client.rpc('treasury_summary',{p_junta_id:junta,p_from_date:draft.starts_on,p_to_date:draft.ends_on}),
    draft.include_movements?ledgerSearch(client,junta,filters,0,100):Promise.resolve(null),
  ]):[null,null];
  const totals=summary?.data?.[0];
  const params=ledgerParams(filters);
  params.set('junta',junta);
  return <>
    {canWrite&&<details className="g-surface g-record g-disclosure"><summary>Preparar rendición</summary>
      <ActionForm action={saveCashReport.bind(null,junta)} label="Guardar borrador">
        <div className="g-fields">
          <label>Título<input name="title" minLength={3} maxLength={160} required/></label>
          <label>Desde<input name="start" type="date" required/></label>
          <label>Hasta<input name="end" type="date" required/></label>
          <label className="g-checkbox"><input name="detail" type="checkbox"/> Incluir detalle de movimientos</label>
          <label>Observaciones<textarea name="notes" maxLength={2000}/></label>
        </div>
      </ActionForm>
    </details>}
    {draft&&<article className="g-surface g-record pilot-receipt">
      <div className="g-surface-head"><h2>{draft.title}</h2><span>Borrador de rendición</span></div>
      <p>{draft.starts_on} al {draft.ends_on}</p>
      {draft.notes&&<p>{draft.notes}</p>}
      {totals ? <dl className="pilot-finance">
        <div><dt>Ingresos</dt><dd>{currency.format(totals.income)}</dd></div>
        <div><dt>Egresos y comisiones</dt><dd>{currency.format(totals.expenses)}</dd></div>
        <div><dt>Saldo del período</dt><dd>{currency.format(totals.balance)}</dd></div>
      </dl>:<p className="g-alert">No pudimos calcular los totales del borrador.</p>}
      {detail?.data?.length ? <div className="g-table-scroll"><table><thead><tr><th>Fecha</th><th>Concepto</th><th>Monto neto</th></tr></thead>
        <tbody>{detail.data.map(row=><tr key={row.id}><td>{row.date}</td><td>{row.description}</td><td>{currency.format(Number(row.net_amount))}</td></tr>)}</tbody></table></div>:null}
      {(detail?.count??0)>100&&<p>La vista muestra los 100 movimientos más recientes del período.</p>}
      <div className="g-tools-actions pilot-no-print"><PrintReceipt/>{canExport&&<a href={'/api/gestion/caja-csv?'+params}>Exportar movimientos del período</a>}</div>
    </article>}
    <section className="g-surface g-record"><h2>Rendiciones preliminares</h2>
      {list.data.length?<ul>{list.data.map(row=><li key={row.id}><Link href={root+'&id='+row.id}>{row.title}</Link></li>)}</ul>:<p>Sin borradores guardados.</p>}
    </section>
  </>;
}
