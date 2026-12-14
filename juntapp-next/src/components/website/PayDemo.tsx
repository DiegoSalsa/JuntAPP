'use client';
import { useEffect, useState } from 'react';

type Quote = {
  junta:string;
  mode:'current'|'pending';
  periods:{period:string;amount:number}[];
  address?:string;
  currentPeriod?:string;
  currentPaid?:boolean;
};
type Search = {query:string;addresses:string[];error?:string};
const amount = new Intl.NumberFormat('es-CL',{style:'currency',currency:'CLP'});
const month = new Intl.DateTimeFormat('es-CL',{month:'long',year:'numeric',timeZone:'UTC'});

async function paymentRequest<T>(slug:string, data:Record<string,unknown>, signal?:AbortSignal):Promise<T> {
  const response = await fetch('/api/cuotas-demo',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({slug,...data}),signal,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result as T;
}

function defaultPeriods(quote:Quote) {
  if (quote.mode==='current') return quote.periods.map(item=>item.period);
  if (!quote.address || !quote.periods.length) return [];
  const payableMonth = quote.periods.find(item=>item.period===quote.currentPeriod) ?? quote.periods.at(-1);
  return payableMonth ? [payableMonth.period] : [];
}

export default function PayDemo({slug}:{slug:string}) {
  const [code,setCode] = useState('');
  const [addressQuery,setAddressQuery] = useState('');
  const [search,setSearch] = useState<Search|null>(null);
  const [quote,setQuote] = useState<Quote|null>(null);
  const [periods,setPeriods] = useState<string[]>([]);
  const [paid,setPaid] = useState<number|null>(null);
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [ready,setReady] = useState(false);
  const term = addressQuery.trim();
  const matches = search?.query===term ? search.addresses : [];
  const searching = term.length>=3 && search?.query!==term;

  useEffect(()=>{
    const consumeFragment = () => {
      const value = location.hash.slice(1);
      if (!value) return;
      history.replaceState(null,'',location.pathname+location.search);
      setCode(value);
      setQuote(null);
      setPaid(null);
      setError('');
    };
    const resume = async (signal:AbortSignal) => {
      if (location.hash) {
        consumeFragment();
        return;
      }
      const response = await fetch('/api/cuotas-demo?slug='+encodeURIComponent(slug),{cache:'no-store',signal});
      if (!response.ok) return;
      const data = await response.json() as Quote;
      if (!signal.aborted) {
        setQuote(data);
        setPeriods(defaultPeriods(data));
      }
    };
    const controller = new AbortController();
    void Promise.resolve().then(()=>{
      if (controller.signal.aborted) return;
      setReady(true);
      return resume(controller.signal);
    }).catch(()=>{});
    window.addEventListener('hashchange',consumeFragment);
    return ()=>{
      controller.abort();
      window.removeEventListener('hashchange',consumeFragment);
    };
  },[slug]);

  useEffect(()=>{
    if (term.length<3 || quote || code) return;
    const controller = new AbortController();
    const timer = setTimeout(async ()=>{
      try {
        const {addresses} = await paymentRequest<{addresses:string[]}>(slug,{operation:'search',query:term},controller.signal);
        if (!controller.signal.aborted) setSearch({query:term,addresses});
      } catch (problem) {
        if (!controller.signal.aborted) {
          setSearch({query:term,addresses:[],error:problem instanceof Error?problem.message:'No pudimos buscar direcciones.'});
        }
      }
    },250);
    return ()=>{
      clearTimeout(timer);
      controller.abort();
    };
  },[slug,term,quote,code]);

  async function consult(address?:string) {
    setBusy(true);
    setError('');
    setPaid(null);
    try {
      const input = address ? {operation:'address',address} : {operation:'exchange',secret:code};
      const data = await paymentRequest<Quote>(slug,input);
      setQuote(data);
      setPeriods(defaultPeriods(data));
      setCode('');
    } catch (problem) {
      setError(problem instanceof Error?problem.message:'No pudimos consultar las cuotas.');
    } finally {
      setBusy(false);
    }
  }

  async function changeAddress() {
    setBusy(true);
    try {
      await paymentRequest(slug,{operation:'reset'});
      setQuote(null);
      setPeriods([]);
      setPaid(null);
      setCode('');
      setAddressQuery('');
      setSearch(null);
      setError('');
    } catch {
      setError('No pudimos reiniciar la búsqueda. Vuelve a intentar.');
    } finally {
      setBusy(false);
    }
  }

  async function simulate() {
    setBusy(true);
    setError('');
    try {
      const result = await paymentRequest<{amount:number}>(slug,{operation:'simulate',periods});
      setPaid(result.amount);
    } catch (problem) {
      setError(problem instanceof Error?problem.message:'No pudimos completar la simulación.');
    } finally {
      setBusy(false);
    }
  }

  const total = quote?.periods.filter(item=>periods.includes(item.period)).reduce((sum,item)=>sum+item.amount,0) ?? 0;
  const selectedPeriod = quote?.periods.find(item=>item.period===periods[0]);

  function periodOptions() {
    return <fieldset><legend>Períodos disponibles</legend>{quote?.periods.map(item=><label key={item.period}>
      <input type="checkbox" checked={periods.includes(item.period)} disabled={busy||quote.mode==='current'}
        onChange={event=>{
          setPaid(null);
          setPeriods(event.target.checked?[...periods,item.period]:periods.filter(period=>period!==item.period));
        }} />
      <span>{month.format(new Date(item.period))}</span><strong>{amount.format(item.amount)}</strong>
    </label>)}</fieldset>;
  }

  return <div className="pay-flow">
    {!quote && !code && <section aria-labelledby="address-title" className="pay-address">
      <h2 id="address-title">Elige tu domicilio</h2>
      <form onSubmit={event=>{
        event.preventDefault();
        if (!busy && matches.length===1) void consult(matches[0]);
      }}>
        <label htmlFor="pay-address-search">Calle y número</label>
        <input id="pay-address-search" type="search" placeholder="Ej. Los Arrayanes 72" autoComplete="off"
          value={addressQuery} maxLength={120} disabled={!ready||busy} aria-describedby="pay-address-hint"
          onChange={event=>{setAddressQuery(event.target.value);setError('');}} />
      </form>
      <div id="pay-address-hint" aria-live="polite">
        {term.length<3 ? <small>Puedes pagar por otra persona si conoces su dirección.</small>
          : searching ? <small>Buscando domicilios…</small>
            : search?.error ? <p className="pay-error">{search.error}</p>
              : !matches.length ? <p>No encontramos esa dirección. Prueba con el nombre de la calle o el número.</p>
                : <span className="pay-visually-hidden">{matches.length} domicilios encontrados.</span>}
      </div>
      {!!matches.length && <ul className="pay-address-results" aria-label="Domicilios encontrados">
        {matches.map(address=><li key={address}><button type="button" disabled={busy} onClick={()=>void consult(address)}>
          <span>{address}</span><span aria-hidden="true">→</span>
        </button></li>)}
      </ul>}
    </section>}
    {!quote && code && <section>
      <p>El enlace de tu junta está listo para consultar.</p>
      <button type="button" disabled={busy} onClick={()=>void consult()}>{busy?'Consultando…':'Consultar cuotas'}</button>
      <button type="button" className="pay-text-button" disabled={busy} onClick={()=>void changeAddress()}>Buscar por dirección</button>
    </section>}
    {quote && <>
      {quote.address ? <div className="pay-selection">
        <h2>{quote.address}</h2>
        <button type="button" className="pay-text-button" disabled={busy} onClick={()=>void changeAddress()}>Cambiar domicilio</button>
      </div> : <><h2>{quote.junta}</h2><p>{quote.mode==='current'?'Período actual':'Selecciona los períodos que quieres simular.'}</p></>}
      {quote.currentPaid && <p className="pay-address-notice">La cuota del mes ya está pagada.</p>}
      {quote.periods.length ? <>
        {quote.address && quote.periods.length>1
          ? <details className="pay-other-periods"><summary>Elegir períodos</summary>{periodOptions()}</details>
          : !quote.address && periodOptions()}
        <div className="pay-total">
          <span>{quote.address && periods.length===1 && selectedPeriod ? month.format(new Date(selectedPeriod.period))
            : quote.address && periods.length>1 ? periods.length+' cuotas' : 'Total de la simulación'}</span>
          <strong>{amount.format(total)}</strong>
        </div>
        <button type="button" disabled={busy||!periods.length} onClick={()=>void simulate()}>{busy?'Validando…':'Simular pago'}</button>
      </> : <p className="pay-address-notice">{quote.address?'No hay cuotas disponibles para pagar por ahora.':'Este acceso no tiene cuotas disponibles.'}</p>}
    </>}
    {error && <p role="alert" className="pay-error">{error}</p>}
    {paid!==null && <p role="status" className="pay-success">Simulación completada por {amount.format(paid)}. No se realizó ningún cobro.</p>}
  </div>;
}
