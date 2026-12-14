'use client';
import { useEffect, useState } from 'react';

type Quote={junta:string;mode:'current'|'pending';periods:{period:string;amount:number}[]};
const amount=new Intl.NumberFormat('es-CL',{style:'currency',currency:'CLP'});
const month=new Intl.DateTimeFormat('es-CL',{month:'long',year:'numeric',timeZone:'UTC'});
export default function PayDemo({slug}:{slug:string}){
  const [code,setCode]=useState('');
  const [fromLink,setFromLink]=useState(false);
  const [quote,setQuote]=useState<Quote|null>(null);
  const [periods,setPeriods]=useState<string[]>([]);
  const [paid,setPaid]=useState<number|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);

  useEffect(()=>{
    let active=true;
    const consumeFragment=()=>{
      const value=location.hash.slice(1);
      if (!value || !active) return false;
      history.replaceState(null,'',location.pathname+location.search);
      setCode(value);setFromLink(true);setQuote(null);setPaid(null);setError('');
      return true;
    };
    const initialize=async()=>{
      await Promise.resolve();
      if (!active || consumeFragment()) return;
      const response=await fetch('/api/cuotas-demo?slug='+encodeURIComponent(slug),{cache:'no-store'});
      if(!response.ok||!active)return;
      const data=await response.json() as Quote;
      if(active){ setQuote(data);if(data.mode==='current'&&data.periods[0])setPeriods([data.periods[0].period]); }
    };
    const handleHash=()=>{consumeFragment();};
    window.addEventListener('hashchange',handleHash);
    void initialize().catch(()=>{});
    return ()=>{active=false;window.removeEventListener('hashchange',handleHash);};
  },[slug]);

  async function consult(){
    setBusy(true);setError('');setPaid(null);
    try{
      const response=await fetch('/api/cuotas-demo',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({operation:'exchange',slug,secret:code.trim()})});
      if(!response.ok)throw new Error((await response.json()).error);
      setCode('');
      const result=await fetch('/api/cuotas-demo?slug='+encodeURIComponent(slug),{cache:'no-store'});
      const data=await result.json();
      if(!result.ok)throw new Error(data.error);
      setQuote(data);
      setPeriods(data.mode==='current'&&data.periods[0]?[data.periods[0].period]:[]);
    }catch(problem){setError(problem instanceof Error?problem.message:'No pudimos consultar las cuotas.');}
    finally{setBusy(false);}
  }

  async function simulate(){
    setBusy(true);setError('');
    try{
      const response=await fetch('/api/cuotas-demo',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({operation:'simulate',slug,periods})});
      const result=await response.json();
      if(!response.ok)throw new Error(result.error);
      setPaid(result.amount);
    }catch(problem){setError(problem instanceof Error?problem.message:'No pudimos completar la simulación.');}
    finally{setBusy(false);}
  }

  return <div className="pay-flow">
    {!quote && <form onSubmit={event=>{event.preventDefault();void consult();}}>
      {fromLink ? <p>El enlace de tu junta está listo para consultar.</p> : <><p>Abre el enlace o escanea el QR que te entregó la directiva.</p>
        <details><summary>Ingresar código manualmente</summary><label>Código privado <input type="password" autoComplete="off" value={code} onChange={event=>setCode(event.target.value)} /></label></details></>}
      <button type="submit" disabled={!code||busy}>{busy?'Consultando…':'Consultar cuotas'}</button>
    </form>}
    {quote && <><h2>{quote.junta}</h2><p>{quote.mode==='current'?'Período actual':'Selecciona los períodos que quieres simular.'}</p>
      {quote.periods.length ? <fieldset><legend>Períodos disponibles</legend>{quote.periods.map(item=><label key={item.period}>
        <input type="checkbox" checked={periods.includes(item.period)} disabled={busy||quote.mode==='current'} onChange={event=>{setPaid(null);setPeriods(event.target.checked?[...periods,item.period]:periods.filter(p=>p!==item.period));}} />
        <span>{month.format(new Date(item.period))}</span><strong>{amount.format(item.amount)}</strong>
      </label>)}</fieldset> : <p>Este acceso no tiene cuotas disponibles.</p>}
      <div className="pay-total"><span>Total de la simulación</span><strong>{amount.format(quote.periods.filter(p=>periods.includes(p.period)).reduce((sum,p)=>sum+p.amount,0))}</strong></div>
      <button type="button" disabled={busy||!periods.length} onClick={()=>void simulate()}>{busy?'Validando…':'Simular pago'}</button>
    </>}
    {error&&<p role="alert" className="pay-error">{error}</p>}
    {paid!==null&&<p role="status" className="pay-success">Simulación completada por {amount.format(paid)}. No se realizó ningún cobro.</p>}
  </div>;
}
