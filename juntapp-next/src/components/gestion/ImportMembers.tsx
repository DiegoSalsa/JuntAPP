'use client';
import { checkSpreadsheetArchive } from '@/lib/spreadsheet-archive';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { readCsv, rowsForImport } from '@/lib/directory-csv';

type Report={rows:{row:number;name:string;error:string|null}[];errors:number;imported:number};
const template='\uFEFFNombre;RUT;Correo;Teléfono;Incorporación;Inscripción;Domicilio\n';

export default function ImportMembers({junta}:{junta:string}){
  const [input,setInput]=useState<Record<string,string>[]>([]);
  const [report,setReport]=useState<Report|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const router=useRouter();

  async function run(rows:Record<string,string>[],commit:boolean){
    const {data,error}=await createClient().rpc('directory_import',{p_junta:junta,p_rows:rows,p_commit:commit});
    if(error)throw new Error(error.code==='42501'?'Tu cuenta no tiene permiso para importar.':error.code==='22023'?error.message:'No pudimos importar el archivo.');
    setReport(data as Report);
    if(commit)router.refresh();
  }

  return <div className="g-form">
    <p>Descarga la plantilla o usa los mismos encabezados en Excel. Solo el nombre es obligatorio. La dirección debe coincidir con un domicilio registrado, incluida su unidad.</p>
    <a download="plantilla-socios.csv" href={'data:text/csv;charset=utf-8,'+encodeURIComponent(template)}>Descargar plantilla CSV</a>
    <label>Archivo CSV o Excel
      <input type="file" accept=".csv,.xlsx" disabled={busy} onChange={async event=>{
        const file=event.target.files?.[0];
        setInput([]);setReport(null);setError('');
        if(!file)return;
        setBusy(true);
        try{
          if(file.size>2_000_000)throw new Error('El archivo debe pesar menos de 2 MB.');
          let sheet:unknown[][];
          if(file.name.toLowerCase().endsWith('.xlsx')){
            await checkSpreadsheetArchive(file);
            const {readSheet}=await import('read-excel-file/browser');
            sheet=await readSheet(file);
          }else if(file.name.toLowerCase().endsWith('.csv'))sheet=readCsv(await file.text());
          else throw new Error('Selecciona un archivo .xlsx o .csv.');
          const rows=rowsForImport(sheet);
          await run(rows,false);
          setInput(rows);
        }catch(problem){setError(problem instanceof Error?problem.message:'No pudimos abrir el archivo.');}
        finally{setBusy(false);}
      }} />
    </label>
    {error&&<p className="g-alert" role="alert">{error}</p>}
    {busy&&<p role="status">Validando archivo…</p>}
    {report&&<>
      <p role="status">{report.imported ? report.imported+' socios inscritos.' : report.rows.length+' filas revisadas · '+report.errors+' con errores.'}</p>
      <div className="g-table-scroll"><table><thead><tr><th>Fila</th><th>Nombre</th><th>Validación</th></tr></thead><tbody>{report.rows.map(row=><tr key={row.row}><td>{row.row}</td><td>{row.name||'—'}</td><td className={row.error?'g-error-text':''}>{row.error||'Válida'}</td></tr>)}</tbody></table></div>
      {report.errors===0&&!report.imported&&<button className="g-button" disabled={busy||!input.length} onClick={async ()=>{
        setBusy(true);setError('');
        try{await run(input,true);}
        catch(problem){setError(problem instanceof Error?problem.message:'La importación no se completó.');}
        finally{setBusy(false);}
      }}>Confirmar importación</button>}
    </>}
  </div>;
}
