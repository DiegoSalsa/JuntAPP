'use client';

import { useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';

type Home = { id:string; address:string };
export default function HomeField({ junta, homes, initial }: {junta:string; homes:Home[]; initial?:Home}) {
  const [selected,setSelected]=useState(initial?.id ?? '');
  const [query,setQuery]=useState('');
  const [results,setResults]=useState(homes);
  const [selectedHome,setSelectedHome]=useState(initial);
  const [lookupError,setLookupError]=useState(false);
  useEffect(()=>{
    const timeout=setTimeout(async ()=>{
      const {data,error}=await createClient().rpc('directory_page',{p_junta:junta,p_kind:'homes',p_query:query,p_limit:20});
      if (!active) return;
      setLookupError(Boolean(error));
      setResults(error ? [] : (data?.rows ?? []) as Home[]);
    },220);
    let active=true;
    return ()=>{active=false;clearTimeout(timeout);};
  },[junta,query]);
  return <>
    <label>Buscar domicilio <input type="search" value={query} onChange={event=>setQuery(event.target.value)} placeholder="Calle o unidad" /></label>
    <label>Domicilio
      <select name="household_id" value={selected} onChange={event=>{
        setSelected(event.target.value);
        if (event.target.value) setSelectedHome(results.find(home=>home.id===event.target.value) ?? selectedHome);
      }}>
        <option value="">Sin domicilio asociado</option>
        {selectedHome && !results.some(home=>home.id===selectedHome.id) && <option value={selectedHome.id}>{selectedHome.address}</option>}
        {results.map(home=><option key={home.id} value={home.id}>{home.address}</option>)}
      </select>
    </label>
    {lookupError && <p role="alert">No pudimos buscar domicilios. Intenta nuevamente.</p>}
  </>;
}
