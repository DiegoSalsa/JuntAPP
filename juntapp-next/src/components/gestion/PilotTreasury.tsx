'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import ManualPayment from './ManualPayment';
import {
  currency, gridParams, monthLabel, offsetMonth, sourceLabel, states,
  type Grid, type TreasuryFilters,
} from '@/lib/pilot-treasury';

type Qr = { address:string; image:string; link:string };
const pageSize = 20;

export default function PilotTreasury({ junta, grid, filters, manual, canExport, qr }: {
  junta:string; grid:Grid; filters:TreasuryFilters; manual:boolean; canExport:boolean; qr:boolean;
}) {
  const router = useRouter();
  const root = '/gestion/'+junta;
  const [search,setSearch] = useState(filters.q);
  const [selectedHome,setSelectedHome] = useState('');
  const [selectedPeriods,setSelectedPeriods] = useState<string[]>([]);
  const [selectedQr,setSelectedQr] = useState<string[]>([]);
  const [qrMode,setQrMode] = useState('current');
  const [qrSheet,setQrSheet] = useState<Qr[]>([]);
  const [working,setWorking] = useState(false);
  const [issue,setIssue] = useState('');
  const [notice,setNotice] = useState('');
  const allVisible = grid.rows.length>0 && grid.rows.every(home=>selectedQr.includes(home.id));
  const lastPage = Math.max(1,Math.ceil(grid.total/pageSize));
  const paymentHome = grid.rows.find(home=>home.id===selectedHome);
  const lastPayable = offsetMonth(grid.current.slice(0,7),12)+'-01';

  useEffect(()=>{
    if (search.trim()===filters.q) return;
    const timer = setTimeout(()=>router.replace(root+'?'+gridParams({...filters,q:search}),{scroll:false}),280);
    return ()=>clearTimeout(timer);
  },[search,filters,root,router]);

  function applyFilters(form:FormData) {
    setSelectedHome('');
    setSelectedPeriods([]);
    setSelectedQr([]);
    router.replace(root+'?'+new URLSearchParams({s:'cuotas',from:String(form.get('from')??''),
      months:String(form.get('months')??''),q:String(form.get('q')??''),
      street:String(form.get('street')??''),status:String(form.get('status')??'all')}),{scroll:false});
  }

  async function generateQr() {
    setIssue('');
    setQrSheet([]);
    setWorking(true);
    try {
      const response = await fetch('/api/gestion/qr-lote',{
        method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({junta, mode:qrMode, households:selectedQr}),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'No se pudo generar la hoja de QR.');
      setQrSheet(result.entries as Qr[]);
    } catch (problem) {
      setIssue(problem instanceof Error ? problem.message : 'No pudimos emitir los códigos.');
    } finally { setWorking(false); }
  }

  return <div className="pilot-grid-root">
    <form className="g-filter pilot-grid-filters" action={applyFilters}>
      <label>Buscar domicilio<input type="search" name="q" value={search} placeholder="Calle o número"
        onChange={event=>setSearch(event.target.value)}/></label>
      <label>Calle<select name="street" defaultValue={filters.street}>
        <option value="">Todas</option>{grid.streets.map(street=><option key={street}>{street}</option>)}
      </select></label>
      <label>Desde<input name="from" type="month" defaultValue={filters.from} required/></label>
      <label>Meses<input name="months" type="number" min={1} max={24} defaultValue={filters.months}/></label>
      <label>Estado<select name="status" defaultValue={filters.status}>{Object.entries(states).filter(([value])=>value!=='unrecorded')
        .map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
      <button type="submit" className="g-button g-secondary">Aplicar filtros</button>
    </form>
    <div className="pilot-grid-actions">
      {manual && <Link className="g-button g-secondary" href={root+'?s=importar&modo=dues'}>Importar cuotas</Link>}
      {canExport && <a className="g-button g-secondary" href={'/api/gestion/tesoreria-excel?'+gridParams(filters)+'&junta='+junta}>Exportar Excel</a>}
    </div>
    <section className="g-surface g-record">
      <div className="g-surface-head"><h2>Recaudación del período</h2></div>
      <dl className="pilot-finance">
        <div><dt>Cuotas pagadas</dt><dd>{grid.summary.paid_count} · {currency.format(grid.summary.paid_amount)}</dd></div>
        <div><dt>Pagos acreditados en JuntAPP</dt><dd>{currency.format(grid.summary.accredited_amount)}</dd></div>
        <div><dt>Pagos históricos importados</dt><dd>{currency.format(grid.summary.historical_amount)}</dd></div>
        <div><dt>Vencidas</dt><dd>{currency.format(grid.summary.overdue_amount)}</dd></div>
        <div><dt>Pendientes del mes</dt><dd>{currency.format(grid.summary.current_amount)}</dd></div>
        <div><dt>Futuras sin pagar</dt><dd>{currency.format(grid.summary.future_amount)}</dd></div>
      </dl>
    </section>
    {manual && paymentHome && selectedPeriods.length>0 && <section className="g-surface g-record">
      <div className="g-surface-head"><h2>Registrar en {paymentHome.address}</h2></div>
      <p>{selectedPeriods.map(monthLabel).join(', ')}</p>
      <ManualPayment household={paymentHome.id} defaultMonth={grid.current.slice(0,7)} fixedPeriods={selectedPeriods}
        onRecorded={()=>{setSelectedPeriods([]);setSelectedHome('');setNotice('Pago registrado en Tesorería.');}}/>
    </section>}
    {notice && <p className="g-success" role="status">{notice}</p>}
    <section className="g-surface">
      <div className="g-surface-head"><h2>Cuotas por domicilio <small>{grid.total} domicilios</small></h2>
        {manual && <small>Selecciona hasta 12 períodos del mismo domicilio para registrar un pago.</small>}
      </div>
      {grid.rows.length ? <div className="g-table-scroll pilot-grid" role="region" aria-label="Cuadrícula mensual desplazable" tabIndex={0}>
        <table><thead><tr><th scope="col">Domicilio</th>{grid.periods.map(period=><th key={period} scope="col">{monthLabel(period)}</th>)}</tr></thead>
          <tbody>{grid.rows.map(home=><tr key={home.id}><th scope="row">
            <Link href={root+'?s=domicilios&id='+home.id}>{home.address}</Link>
            <small>{home.residents} {home.residents===1?'residente':'residentes'}</small>
            {qr && <label className="g-checkbox"><input type="checkbox" checked={selectedQr.includes(home.id)}
              onChange={event=>setSelectedQr(current=>event.target.checked?[...current,home.id]:current.filter(id=>id!==home.id))}/>
              QR</label>}
          </th>{home.cells.map(cell=><td key={cell.period} className={'pilot-cell pilot-'+cell.state}>
            {manual && ['overdue','current','future','refunded'].includes(cell.state) && cell.period<=lastPayable
              ? <label className="g-checkbox"><input type="checkbox"
                  aria-label={'Seleccionar '+home.address+' '+monthLabel(cell.period)}
                  checked={selectedHome===home.id&&selectedPeriods.includes(cell.period)}
                  disabled={selectedHome===home.id&&selectedPeriods.length>=12&&!selectedPeriods.includes(cell.period)}
                  onChange={event=>{
                    if (selectedHome!==home.id) {setSelectedHome(home.id);setSelectedPeriods([cell.period]);}
                    else setSelectedPeriods(current=>event.target.checked?[...current,cell.period].sort():current.filter(p=>p!==cell.period));
                  }}/>{states[cell.state]}</label> : <span>{states[cell.state]}</span>}
            {cell.state!=='unrecorded' && <small>{currency.format(cell.amount)}</small>}
            {cell.source && <small>{sourceLabel(cell.source)}</small>}
            {cell.receipt && <Link href={root+'/comprobante/'+cell.receipt}>Comprobante</Link>}
          </td>)}</tr>)}</tbody></table>
      </div> : <p className="g-empty">Sin domicilios para los filtros indicados.</p>}
      <nav className="g-pagination" aria-label="Paginación de cuotas">
        {filters.page>1?<Link href={root+'?'+gridParams(filters,filters.page-1)}>Anterior</Link>:<span/>}
        <span>Página {filters.page} de {lastPage}</span>
        {filters.page<lastPage?<Link href={root+'?'+gridParams(filters,filters.page+1)}>Siguiente</Link>:<span/>}
      </nav>
    </section>

    {qr && <section className="g-surface g-record">
      <div className="g-surface-head"><h2>QR individuales de prueba</h2></div>
      <p>Marca los domicilios en la cuadrícula. Al emitir un QR permanente, se reemplaza la credencial anterior de la misma modalidad.</p>
      <div className="g-tools-actions">
        <label>Modalidad<select value={qrMode} onChange={event=>setQrMode(event.target.value)}>
          <option value="current">Período actual</option><option value="pending">Períodos pendientes</option>
        </select></label>
        <button type="button" className="g-button g-secondary" disabled={working||!grid.rows.length} onClick={()=>
          setSelectedQr(allVisible?[]:grid.rows.map(home=>home.id))}>
          {allVisible?'Quitar selección de esta página':'Seleccionar domicilios de esta página'}
        </button>
        <button type="button" className="g-button" disabled={working||!selectedQr.length} onClick={()=>{
          if (window.confirm('¿Emitir '+selectedQr.length+' QR permanentes de prueba?')) void generateQr();
        }}>{working?'Emitiendo…':'Emitir '+selectedQr.length+' QR de prueba'}</button>
      </div>
      {issue && <p className="g-alert" role="alert">{issue}</p>}
    </section>}
    {!!qrSheet.length && <section className="g-surface g-record pilot-qr-print">
      <div className="g-surface-head"><h2>Hoja de QR para entrega individual</h2>
        <button type="button" className="g-button g-secondary pilot-no-print" onClick={()=>window.print()}>Imprimir hoja</button></div>
      <div className="pilot-qr-sheet">{qrSheet.map(entry=><article key={entry.link}>
        <strong>{entry.address}</strong>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={entry.image} width={144} height={144} alt={'QR del domicilio '+entry.address}/>
        <a href={entry.link} target="_blank" rel="noreferrer" className="pilot-no-print">Abrir simulación</a>
      </article>)}</div>
    </section>}
  </div>;
}
