'use client';

import { useEffect, useState } from 'react';
import type { GuestProvider } from '@/lib/guest-mp';

type Calendar = { address: string; mode: 'current' | 'pending'; firstPeriod: string; lastPeriod: string; currentPeriod: string; selection?: string };
type Result = {
  operation: string; amount: number; state: string; provider?: string;
  receipt?: { reference: string; confirmedAt: string; periods: string[]; amount: number } | null;
};
const currency = new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP' });
const month = new Intl.DateTimeFormat('es-CL', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthLabel = (value: string) => month.format(new Date(value));

async function paymentRequest<T>(slug: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/cuotas-demo', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug, ...input }), signal,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result as T;
}

function calendarOptions({ firstPeriod, lastPeriod }: Calendar) {
  const current = new Date(firstPeriod);
  const result: string[] = [];
  while (current <= new Date(lastPeriod) && result.length < 24) {
    result.push(current.toISOString().slice(0, 10));
    current.setUTCMonth(current.getUTCMonth() + 1);
  }
  return result;
}

export default function PayDemo({ slug, provider }: { slug: string; provider?: GuestProvider }) {
  const [code, setCode] = useState('');
  const [addressQuery, setAddressQuery] = useState('');
  const [search, setSearch] = useState<{ query: string; addresses: string[]; error?: string } | null>(null);
  const [calendar, setCalendar] = useState<Calendar | null>(null);
  const [periods, setPeriods] = useState<string[]>([]);
  const [amount, setAmount] = useState<number | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [receiptToken,setReceiptToken]=useState('');
  const [recoveryLink,setRecoveryLink]=useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const term = addressQuery.trim();
  const validSearch = term.length >= 5 && /\p{L}{2}/u.test(term) && /(^|\s)\d+[a-z]?(\s|$)/i.test(term);
  const matches = search?.query === term ? search.addresses : [];
  const storageKey = 'juntapp:checkout:' + slug;

  useEffect(() => {
    const controller = new AbortController();
    const consumeFragment = () => {
      const fragment = location.hash.slice(1);
      if (!fragment) return;
      history.replaceState(null, '', location.pathname + location.search);
      const receiptMatch=/^comprobante=([a-zA-Z0-9_-]{43})$/.exec(fragment);
      setReceiptToken(receiptMatch?.[1]??'');
      setCode(receiptMatch?'':fragment);
      setCalendar(null);
      setResult(null);
      setAmount(null);
      setError('');
    };
    async function resume() {
      if (location.hash) { consumeFragment(); return; }
      const suffix = '?slug=' + encodeURIComponent(slug);
      const fromProvider = new URL(location.href).searchParams.get('operacion');
      if (fromProvider) history.replaceState(null,'',location.pathname);
      const reference = fromProvider ?? sessionStorage.getItem(storageKey);
      const mode = reference ? '&operation=' + encodeURIComponent(reference)
        : sessionStorage.getItem(storageKey + ':dismissed') ? '' : '&recover=1';
      const response = await fetch('/api/cuotas-demo' + suffix + mode, {
        signal: controller.signal, cache: 'no-store',
      });
      if (!response.ok) return;
      const data = await response.json() as Calendar | Result;
      if ('state' in data) {
        setResult(data);
        sessionStorage.setItem(storageKey, data.operation);
        if (fromProvider) {
          const verified = await paymentRequest<Result>(slug, { operation: 'reconcile', reference: data.operation }, controller.signal).catch(() => null);
          if (verified && !controller.signal.aborted) setResult(verified);
        }
      } else {
        setCalendar(data);
        setPeriods([data.currentPeriod]);
      }
    }
    void Promise.resolve().then(() => {
      if (controller.signal.aborted) return;
      setReady(true);
      return resume();
    }).catch(() => {});
    window.addEventListener('hashchange', consumeFragment);
    return () => { controller.abort(); window.removeEventListener('hashchange', consumeFragment); };
  }, [slug, storageKey]);

  useEffect(() => {
    if (!provider || !validSearch || calendar || code || result || receiptToken) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const { addresses } = await paymentRequest<{ addresses: string[] }>(slug, { operation: 'search', query: term }, controller.signal);
        if (!controller.signal.aborted) setSearch({ query: term, addresses });
      } catch (problem) {
        if (!controller.signal.aborted) setSearch({
          query: term, addresses: [], error: problem instanceof Error ? problem.message : 'No pudimos buscar direcciones.',
        });
      }
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [slug, term, validSearch, calendar, code, result,provider,receiptToken]);

  async function run(operation: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await operation();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'No pudimos completar la operación.');
    } finally {
      setBusy(false);
    }
  }

  function chooseAddress(address?: string) {
    return run(async () => {
      const input = address ? { operation: 'address', address } : { operation: 'exchange', secret: code };
      const data = await paymentRequest<Calendar>(slug, input);
      setCalendar(data);
      setPeriods([data.currentPeriod]);
      setCode('');
    });
  }

  function reset() {
    return run(async () => {
      await paymentRequest(slug, { operation: 'reset' });
      sessionStorage.removeItem(storageKey);
      sessionStorage.setItem(storageKey + ':dismissed', '1');
      setCalendar(null);
      setPeriods([]);
      setResult(null);
      setAmount(null);
      setCode('');
      setRecoveryLink('');
      setAddressQuery('');
      setSearch(null);
    });
  }

  function reserve() {
    return run(async () => {
      try {
        const next = await paymentRequest<Result>(slug, { operation: 'reserve', periods, amount, selection: calendar?.selection });
        sessionStorage.setItem(storageKey, next.operation);
        sessionStorage.removeItem(storageKey + ':dismissed');
        setResult(next);
      } catch (problem) {
        setAmount(null);
        throw problem;
      }
    });
  }

  function saveRecoveryLink() {
    return run(async()=>{
      const response=await fetch('/api/cuotas-demo/comprobante',{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({action:'issue',slug,operation:result?.operation})});
      if(!response.ok) throw new Error('No pudimos preparar el enlace del comprobante.');
      const {token}=await response.json() as {token:string};
      setRecoveryLink(location.origin+location.pathname+'#comprobante='+token);
    });
  }

  function recoverDownload() {
    return run(async()=>{
      const response=await fetch('/api/cuotas-demo/comprobante',{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({action:'recover',slug,token:receiptToken})});
      if(!response.ok) throw new Error('El enlace del comprobante venció, fue reemplazado o el pago está en revisión.');
      const url=URL.createObjectURL(await response.blob());
      const anchor=document.createElement('a');
      anchor.href=url;
      anchor.download='comprobante-juntapp.html';
      anchor.click();
      setTimeout(()=>URL.revokeObjectURL(url),2_000);
    });
  }

  const showAddress = provider && !calendar && !code && !result && !receiptToken;
  const currentProvider=result?.provider??provider;
  const online=currentProvider==='mp_sandbox'||currentProvider==='mp_live';
  const live=currentProvider==='mp_live';
  return <div className="pay-flow">

    {receiptToken&&<section><h2>Recuperar comprobante</h2>
      <button type="button" disabled={busy} onClick={()=>void recoverDownload()}>Descargar comprobante</button>
    </section>}
    {ready&&!provider&&!result&&!receiptToken&&<p>El pago en línea aún no está habilitado para esta junta.</p>}
    {showAddress && <section aria-labelledby="address-title" className="pay-address">
      <h2 id="address-title">Elige tu domicilio</h2>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (!busy && matches.length === 1) void chooseAddress(matches[0]);
      }}>
        <label htmlFor="pay-address-search">Calle y número</label>
        <input id="pay-address-search" type="search" placeholder="Ej. Los Arrayanes 72" autoComplete="off"
          maxLength={120} value={addressQuery} disabled={busy || !ready} aria-describedby="pay-address-hint"
          onChange={(event) => { setAddressQuery(event.target.value); setError(''); }} />
      </form>
      <div id="pay-address-hint" aria-live="polite">
        {!validSearch ? <small>Escribe parte del nombre de la calle y el número exacto. Puedes pagar por otra persona.</small>
          : search?.query !== term ? <small>Buscando domicilios…</small>
          : search.error ? <p className="pay-error">{search.error}</p>
          : !matches.length ? <p>No encontramos esa dirección. Revisa la calle y el número.</p>
          : <span className="pay-visually-hidden">{matches.length} domicilios encontrados.</span>}
      </div>
      {!!matches.length && <ul className="pay-address-results" aria-label="Domicilios encontrados">
        {matches.map((address) => <li key={address}><button type="button" disabled={busy} onClick={() => void chooseAddress(address)}>
          <span>{address}</span><span aria-hidden="true">→</span>
        </button></li>)}
      </ul>}
    </section>}
    {provider && code && !result && <section>
      <button type="button" disabled={busy} onClick={() => void chooseAddress()}>Usar dirección del enlace</button>
      <button type="button" className="pay-text-button" disabled={busy} onClick={() => void reset()}>Buscar por dirección</button>
    </section>}
    {provider && calendar && !result && !receiptToken && <section>
      <div className="pay-selection"><h2>{calendar.address}</h2>
        <button type="button" className="pay-text-button" disabled={busy} onClick={() => void reset()}>Cambiar domicilio</button>
      </div>
      {calendar.mode === 'current' ? <p>Período actual · {monthLabel(calendar.currentPeriod)}</p> : <>
        <p>{periods.length ? periods.map(monthLabel).join(', ') : 'Elige al menos un período.'}</p>
        <details className="pay-other-periods"><summary>Elegir períodos</summary>
          <fieldset><legend>Selecciona hasta 12 meses</legend>
            {calendarOptions(calendar).map((period) => <label key={period}>
              <input type="checkbox" checked={periods.includes(period)} disabled={busy || (periods.length === 12 && !periods.includes(period))}
                onChange={(event) => {
                  setPeriods(event.target.checked ? [...periods, period].sort() : periods.filter((p) => p !== period));
                  setAmount(null);
                  setError('');
                }} />{monthLabel(period)}
            </label>)}
          </fieldset>
        </details>
      </>}
      {amount === null ? <button type="button" disabled={busy || !periods.length} onClick={() => void run(async () => {
        const quote = await paymentRequest<{ amount: number }>(slug, { operation: 'quote', periods, selection: calendar.selection });
        setAmount(quote.amount);
      })}>Ver monto</button> : <>
        <div className="pay-total"><span>Total de {periods.length === 1 ? 'la cuota' : 'las cuotas'}</span><strong>{currency.format(amount)}</strong></div>
        <button type="button" disabled={busy} onClick={() => void reserve()}>{online?'Preparar pago con Mercado Pago':'Continuar al pago de prueba'}</button>
      </>}
    </section>}
    {result && <section>
      <h2>{live?'Pago de cuotas':'Pago de prueba'}</h2>
      <div className="pay-total"><span>Monto</span><strong>{currency.format(result.amount)}</strong></div>
      {provider && online && ['pending','preference_created'].includes(result.state) &&
        <button type="button" disabled={busy} onClick={() => void run(async () => {
          const next = await paymentRequest<{ checkout: string }>(slug, { operation: 'checkout', reference: result.operation });
          location.assign(next.checkout);
        })}>Abrir Mercado Pago</button>}
      {online && ['preference_created','processing','pending','expired','review'].includes(result.state) &&
        <button type="button" className="pay-text-button" disabled={busy} onClick={() => void run(async () => {
          setResult(await paymentRequest<Result>(slug, { operation: 'reconcile', reference: result.operation }));
        })}>Consultar estado</button>}
      {provider==='simulated' && !online && result.state === 'pending' && <button type="button" disabled={busy} onClick={() => void run(async () => {
        setResult(await paymentRequest<Result>(slug, { operation: 'confirm', reference: result.operation }));
      })}>Confirmar con el proveedor simulado</button>}
      {result.receipt && <div role="status" className="pay-success">
        <h3>{live?'Comprobante de pago':'Comprobante de prueba'}</h3>
        <p>{online?(live?'Pago confirmado por Mercado Pago':'Pago de prueba confirmado por Mercado Pago'):'Pago simulado acreditado'} por {currency.format(result.receipt.amount)}.</p>
        <p>{result.receipt.periods.map(monthLabel).join(', ')}</p>
        <p>Referencia {result.receipt.reference}</p>
        <button type="button" className="pay-text-button" onClick={() => window.print()}>Imprimir comprobante</button>
        <a className="pay-text-button" href={'/api/cuotas-demo/comprobante?'+new URLSearchParams({slug,operacion:result.operation})}>Descargar comprobante</a>
        {!recoveryLink&&<button type="button" className="pay-text-button" disabled={busy} onClick={()=>void saveRecoveryLink()}>Obtener enlace privado</button>}
        {recoveryLink&&<label>Enlace privado de este comprobante · 90 días
          <input readOnly value={recoveryLink} onFocus={event=>event.currentTarget.select()}/>
        </label>}
      </div>}
      {!result.receipt && !['pending','preference_created'].includes(result.state) && <p role="status">
        {result.state==='processing'?'Mercado Pago aún está procesando el pago.':result.state==='refunded'?'Pago devuelto.':
          result.state==='review'?'La operación está en revisión.':'La operación no está disponible para pagar.'}
      </p>}
      {provider&&<button type="button" className="pay-text-button" disabled={busy} onClick={() => void reset()}>Pagar otro domicilio</button>}
    </section>}
    {error && <p role="alert" className="pay-error">{error}</p>}
  </div>;
}
