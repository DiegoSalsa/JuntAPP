'use client';

import { useState } from 'react';
import { checkSpreadsheetArchive } from '@/lib/spreadsheet-archive';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { csvCell, readCsv } from '@/lib/directory-csv';
import { fields, historyHeader, historyRate, parseHistory, parseRoster, rosterHeader, rosterMapping, rosterSourceColumns,
  type HistoryRow, type ImportReport, type Mapping, type RosterField, type RosterRow, type Sheet } from '@/lib/pilot-import';

export type Batch = { id: string; kind: 'roster' | 'dues'; source: string; created_at: string; summary: Record<string, number> };
type Mode = Batch['kind'];
type Correction = Partial<RosterRow & Pick<HistoryRow, 'residents'>>;
const money = new Intl.NumberFormat('es-CL', { style:'currency', currency:'CLP' });
const labels = { new:'Lista', existing:'Ya existe', skip:'Omitida', error:'Por revisar' };
const perPage = 15;

function sheetSelection(sheets: Sheet[], mode: Mode) {
  if (mode === 'roster') return sheets.reduce((best, sheet, index) =>
    rosterHeader(sheet.data).score > rosterHeader(sheets[best]?.data ?? []).score ? index : best, 0);
  return Math.max(0, sheets.findIndex(sheet => historyHeader(sheet.data) >= 0));
}

export default function PilotImport({ junta, roster, dues, batches, initialMode }: {
  junta: string; roster: boolean; dues: boolean; batches: Batch[]; initialMode?: Mode;
}) {
  const [mode, setMode] = useState<Mode>(dues && (!roster || initialMode==='dues') ? 'dues' : 'roster');
  const [fileName, setFileName] = useState('');
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const [sheet, setSheet] = useState(0);
  const [header, setHeader] = useState(0);
  const [mapping, setMapping] = useState<Mapping>(rosterMapping());
  const [rate, setRate] = useState('');
  const [corrections, setCorrections] = useState<Record<number, Correction>>({});
  const [report, setReport] = useState<ImportReport | null>(null);
  const [keepSource, setKeepSource] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [observations, setObservations] = useState<'all'|'errors'|'warnings'>('all');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<RosterRow | HistoryRow | null>(null);
  const [previewRows, setPreviewRows] = useState<(RosterRow | HistoryRow)[]>([]);
  const [acknowledged, setAcknowledged] = useState(false);
  const router = useRouter();
  const rows = sheets[sheet]?.data ?? [];
  const sourceColumns = rosterSourceColumns(rows[header]);
  const visible = report?.rows.filter(row => observations==='all' || (observations==='errors' ? row.errors.length : row.warnings.length)) ?? [];

  function invalidate() {
    setReviewed(false);
    setAcknowledged(false);
    setError('');
  }
  function resetSelection(tabs: Sheet[], index: number, nextMode: Mode) {
    const data = tabs[index]?.data ?? [];
    const at = nextMode === 'roster' ? rosterHeader(data).index : Math.max(0, historyHeader(data));
    setSheet(index);
    setHeader(at);
    setRate(String(historyRate(data, at) ?? ''));
    setMapping(rosterMapping(data[at]));
    setKeepSource(false);
    setCorrections({});
    setReport(null);
    setSelected(null);
    invalidate();
  }

  async function openFile(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setReport(null);
    setSheets([]);
    invalidate();
    try {
      if (file.size > 2_000_000) throw new Error('El archivo debe pesar menos de 2 MB.');
      let book: Sheet[];
      if (/\.csv$/i.test(file.name)) {
        const bytes=await file.arrayBuffer();
        let contents:string;
        try {contents=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
        catch {contents=new TextDecoder('windows-1252').decode(bytes);}
        book=[{sheet:'CSV',data:readCsv(contents,1000)}];
      }
      else if (/\.xlsx$/i.test(file.name)) {
        await checkSpreadsheetArchive(file);
        const { default: readWorkbook } = await import('read-excel-file/browser');
        book = await readWorkbook(file);
      } else throw new Error('Selecciona un archivo .xlsx o .csv.');
      if (!book.length || book.length > 8 || book.some(tab => tab.data.length > 1050 || tab.data.some(line => line.length > 80))) {
        throw new Error('La planilla admite hasta 8 hojas, 1.050 filas por hoja y 80 columnas.');
      }
      setFileName(file.name.slice(0, 160));
      setSheets(book);
      resetSelection(book, sheetSelection(book, mode), mode);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'No pudimos leer el archivo.');
    } finally { setBusy(false); }
  }

  async function run(apply: boolean) {
    if (apply && (!reviewed || report?.errors || !acknowledged)) return;
    setBusy(true);
    setError('');
    try {
      const historical = mode === 'dues' ? parseHistory(rows, header, Number(rate)) : null;
      const input = (historical?.source ?? parseRoster(rows, header, mapping, keepSource)).map(row => ({...row,...corrections[row.row]}));
      if (!input.length || input.length > 1000) throw new Error('La importación admite de 1 a 1.000 filas con datos.');
      const parseIssues = historical?.problems.filter(issue => !corrections[issue.row]?.skip) ?? [];
      if (parseIssues.length) {
        setPreviewRows(input);
        setReport({rows:parseIssues,errors:parseIssues.length,warnings:0,summary:{}});
        setReviewed(true);
        setObservations('errors');
        setPage(1);
        return;
      }
      const client = createClient();
      const args = { p_junta:junta,p_source:fileName,p_rows:input,p_apply:apply };
      const { data, error: failed } = mode === 'roster'
        ? await client.rpc('pilot_import_roster',args)
        : await client.rpc('pilot_import_dues',{...args,p_rate:Number(rate),p_review:apply ? report?.review : undefined});
      if (failed) {
        if (failed.code === '22023') throw new Error(failed.message);
        if (failed.code === '42501') throw new Error('Tu cargo no autoriza esta importación.');
        throw new Error('La importación se detuvo. Vuelve a revisar las coincidencias y vuelve a intentar.');
      }
      setReport(data as ImportReport);
      setPreviewRows(input);
      setPage(1);
      setSelected(null);
      setObservations(data.errors ? 'errors' : 'all');
      setReviewed(true);
      setAcknowledged(false);
      if (apply) router.refresh();
    } catch (problem) {
      setReviewed(false);
      setError(problem instanceof Error ? problem.message : 'No pudimos procesar la importación.');
    } finally { setBusy(false); }
  }

  function reportDownload() {
    if (!report) return;
    const contents = [['Fila','Registro','Resultado','Errores','Advertencias'], ...report.rows.map(row =>
      [row.row,row.name,labels[row.status],row.errors.join(' | '),row.warnings.join(' | ')])]
      .map(row => row.map(csvCell).join(';')).join('\r\n');
    const href = URL.createObjectURL(new Blob(['\uFEFF'+contents],{type:'text/csv;charset=utf-8'}));
    const link = document.createElement('a');
    link.href = href;
    link.download = 'diferencias-importacion.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }

  function applyCorrection(form: FormData) {
    if (!selected) return;
    const changed: Correction = { skip:form.get('skip') === 'on', address:String(form.get('address') ?? '').trim() };
    if (mode === 'roster') {
      for (const name of Object.keys(fields) as RosterField[]) changed[name] = String(form.get(name) ?? '').trim();
      changed.distinct = form.get('distinct') === 'on';
    }
    setCorrections(previous => ({...previous,[selected.row]:changed}));
    setSelected(null);
    invalidate();
  }

  return <>
    <section className="g-surface g-record">
      <div className="g-surface-head"><h2>{mode === 'roster' ? 'Importar padrón' : 'Importar cuotas históricas'}</h2></div>
      <fieldset className="pilot-fieldset g-form" disabled={busy}>
        {roster && dues && <div className="g-tools-actions" aria-label="Tipo de importación">
          {(['roster','dues'] as const).map(value => <button key={value} type="button"
            className={'g-button '+(mode === value ? '' : 'g-secondary')} aria-pressed={mode === value}
            onClick={() => {setMode(value);resetSelection(sheets,sheetSelection(sheets,value),value);}}>
            {value === 'roster' ? 'Socios y domicilios' : 'Cuadrícula de cuotas'}
          </button>)}
        </div>}
        <p>{mode === 'roster'
          ? 'La vista previa contrasta la planilla con el padrón. Corrige u omite las filas ambiguas antes de confirmar.'
          : 'Usa la cuadrícula original. Las marcas de pago se conservan como evidencia histórica, separadas de la caja y los comprobantes.'}</p>
        <label>Planilla Excel o CSV<input type="file" accept=".xlsx,.csv" onChange={event=>void openFile(event.target.files?.[0])}/></label>
        {Boolean(sheets.length) && <>
          <div className="g-fields">
            <label>Hoja<select value={sheet} onChange={event=>resetSelection(sheets,Number(event.target.value),mode)}>
              {sheets.map((tab,index)=><option key={tab.sheet} value={index}>{tab.sheet}</option>)}
            </select></label>
            <label>Fila de encabezados<input type="number" min={1} max={rows.length} value={header+1} onChange={event=>{
              const value = Math.min(rows.length - 1, Math.max(0,Number(event.target.value)-1));
              setHeader(value);
              setMapping(rosterMapping(rows[value]));
              setRate(String(historyRate(rows,value) ?? ''));
              setCorrections({});
              invalidate();
            }}/></label>
          </div>
          {mode === 'roster' ? <details className="g-disclosure">
            <summary>Correspondencia de columnas</summary>
            <div className="g-fields">
              {(Object.entries(fields) as [RosterField,string][]).map(([field,label])=><label key={field}>{label}
                <select value={mapping[field]} onChange={event=>{
                  setMapping(current=>({...current,[field]:Number(event.target.value)}));
                  setCorrections({});
                  invalidate();
                }}>
                  <option value={-1}>Sin columna</option>
                  {rows[header]?.map((cell,index)=><option key={index} value={index}>{String(cell ?? 'Columna '+(index+1))}</option>)}
                </select></label>)}
            </div>
          </details> : <label>Cuota mensual de la fuente (CLP)<input type="number" min={500} max={1000000} step={1}
            value={rate} onChange={event=>{setRate(event.target.value);invalidate();}}/></label>}
          {mode==='roster' && sourceColumns.length>0 && <label className="g-checkbox">
            <input type="checkbox" checked={keepSource} onChange={event=>{setKeepSource(event.target.checked);invalidate();}} />
            Conservar como datos históricos los campos {sourceColumns.map(item=>item.label).join(', ')}
          </label>}
          <button type="button" className="g-button" onClick={()=>void run(false)}>{busy ? 'Revisando…' : 'Revisar planilla'}</button>
        </>}
      </fieldset>
      {busy && <p role="status">Procesando la planilla…</p>}
      {error && <p className="g-alert" role="alert">{error}</p>}
    </section>

    {report && <section className="g-surface g-record">
      <div className="g-surface-head"><h2>{report.batch ? 'Lote registrado' : 'Vista previa'}</h2>
        {!!report.rows.length && <button type="button" className="g-button g-secondary" onClick={reportDownload}>Descargar diferencias</button>}
      </div>
      {report.batch ? <p className="g-success" role="status">{report.repeated ? 'El lote ya estaba aplicado.' : 'Importación confirmada.'} Folio {report.batch.slice(0,8)}.</p>
        : <p role="status">{report.errors} filas con errores · {report.warnings} con advertencias.{!reviewed && ' Vuelve a revisar la planilla para aplicar los cambios.'}</p>}
      <BatchSummary mode={mode} summary={report.summary}/>
      {!report.batch && <>
        <label>Filtrar filas<select value={observations} onChange={event=>{
          const value=event.target.value;
          if(value==='all'||value==='errors'||value==='warnings') setObservations(value);
          setPage(1);
        }}>
          <option value="all">Todas las filas</option><option value="errors">Solo errores</option><option value="warnings">Solo advertencias</option>
        </select></label>
        {selected && <form key={selected.row} className="g-form pilot-edit" action={applyCorrection}>
          <h3>Revisar fila {selected.row}</h3>
          <div className="g-fields">{mode === 'roster'
            ? (Object.entries(fields) as [RosterField,string][]).map(([field,label])=><label key={field}>{label}
              <input name={field} defaultValue={(selected as RosterRow)[field]}/></label>)
            : <label>Domicilio<input name="address" defaultValue={selected.address}/></label>}</div>
          {mode === 'roster' && <label className="g-checkbox"><input type="checkbox" name="distinct"
            defaultChecked={(selected as RosterRow).distinct}/> Revisé los RUT distintos y confirmé que son personas diferentes</label>}
          <label className="g-checkbox"><input type="checkbox" name="skip" defaultChecked={selected.skip}/> Omitir esta fila del lote</label>
          <div className="g-tools-actions"><button className="g-button">Guardar revisión</button><button type="button"
            className="g-button g-secondary" onClick={()=>setSelected(null)}>Cancelar</button></div>
        </form>}
        {visible.length ? <div className="g-table-scroll"><table>
          <thead><tr><th scope="col">Fila</th><th scope="col">Registro</th><th scope="col">Resultado</th><th scope="col">Observaciones</th><th scope="col">Acción</th></tr></thead>
          <tbody>{visible.slice((page-1)*perPage,page*perPage).map(row=><tr key={row.row}>
            <td>{row.row}</td><td>{row.name || 'Sin nombre'}</td><td>{labels[row.status]}</td>
            <td>{row.errors.map(error=> <span key={error} className="pilot-issue g-error-text">{error}</span>)}
              {row.warnings.map((warning,i)=><span key={i} className="pilot-issue">{warning}</span>)}</td>
            <td><button type="button" className="g-button g-secondary" disabled={busy}
              aria-label={'Revisar fila '+row.row} onClick={()=>setSelected(previewRows.find(item=>item.row===row.row)??null)}>Revisar</button></td>
          </tr>)}</tbody>
        </table></div> : <p>Sin filas para este filtro.</p>}
        {visible.length>perPage && <div className="pilot-pager">
          <button type="button" className="g-button g-secondary" disabled={page===1} onClick={()=>setPage(page-1)}>Anterior</button>
          <span>Página {page} de {Math.ceil(visible.length/perPage)}</span>
          <button type="button" className="g-button g-secondary" disabled={page*perPage>=visible.length} onClick={()=>setPage(page+1)}>Siguiente</button>
        </div>}
        {reviewed && report.errors===0 && <div className="g-form">
          <label className="g-checkbox"><input type="checkbox" checked={acknowledged}
            onChange={event=>setAcknowledged(event.target.checked)}/> Revisé las advertencias y los totales del lote</label>
          <button type="button" className="g-button" disabled={!acknowledged || busy} onClick={()=>void run(true)}>Confirmar lote</button>
        </div>}
      </>}
    </section>}

    <section className="g-surface g-record">
      <div className="g-surface-head"><h2>Lotes de importación</h2></div>
      {batches.length ? <div className="g-table-scroll"><table>
        <thead><tr><th>Folio</th><th>Fecha</th><th>Tipo</th><th>Archivo</th><th>Resultado</th></tr></thead>
        <tbody>{batches.map(batch=><tr key={batch.id}><td>{batch.id.slice(0,8)}</td>
          <td>{new Date(batch.created_at).toLocaleDateString('es-CL',{timeZone:'America/Santiago'})}</td>
          <td>{batch.kind==='roster' ? 'Padrón' : 'Cuotas históricas'}</td><td>{batch.source}</td>
          <td>{batch.kind==='roster' ? (batch.summary.new ?? 0)+' inscripciones'
            : (batch.summary.paid ?? 0)+' marcas pagadas · '+money.format(batch.summary.source_paid_total ?? 0)}</td></tr>)}</tbody>
      </table></div> : <p>Todavía no se han confirmado lotes.</p>}
    </section>
  </>;
}

function BatchSummary({ mode, summary }: {mode:Mode;summary:Record<string, number>}) {
  if (mode==='roster' && summary.new !== undefined) return <p>{summary.new} inscripciones nuevas · {summary.existing} ya registradas · {summary.skipped} omitidas.</p>;
  if (mode==='dues' && summary.paid !== undefined) return <div className="pilot-import-summary">
    <p><strong>{summary.homes} domicilios · {summary.paid} mensualidades pagadas · {money.format(summary.source_paid_total)}</strong></p>
    <p>{summary.future_paid} pagadas para períodos futuros · {summary.confirmed_existing} ya acreditadas en JuntAPP.</p>
    <p>{summary.overdue} vencidas · {summary.unpaid_current} del período actual · {summary.future_unpaid} futuras sin pago.</p>
  </div>;
  return null;
}
