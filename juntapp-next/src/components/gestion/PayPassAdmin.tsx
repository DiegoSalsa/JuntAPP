'use client';

import { useState } from 'react';

type Pass={id:string;mode:'current'|'pending';created_at:string;expires_at:string|null;revoked_at:string|null;active:boolean};
export default function PayPassAdmin({junta,household,slug}:{junta:string;household:string;slug:string}){
  const [listed,setListed]=useState<Pass[]|null>(null);
  const [access,setAccess]=useState<{href:string;image:string}|null>(null);
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  async function request(operation:string,extra:Record<string,string|boolean>={}){
    const response=await fetch('/api/gestion/credenciales',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({junta,household,operation,...extra})});
    const result=await response.json();
    if(!response.ok)throw new Error(result.error);
    return result;
  }
  async function change(operation:string,extra:Record<string,string|boolean>={}){
    setBusy(true);setMessage('');setAccess(null);
    try{
      const result=operation==='list'?await request('list'):await request(operation,extra);
      if(result.secret){
        const url=new URL('/junta/'+slug+'/pagar',location.origin);
        url.hash=result.secret;
        const {toDataURL}=await import('qrcode');
        setAccess({href:url.href,image:await toDataURL(url.href,{width:256,margin:3,errorCorrectionLevel:'M'})});
        setMessage('Acceso listo. Guarda la imagen o comparte el enlace con el domicilio.');
      }
      const now=Date.now();
      setListed(((operation==='list'?result:await request('list')).data as Pass[]).map(pass=>({...pass,active:!pass.revoked_at&&(!pass.expires_at||Date.parse(pass.expires_at)>now)})));
      if(operation==='revoke')setMessage('Acceso revocado. Las sesiones abiertas ya no sirven.');
    }catch(error){setMessage(error instanceof Error ? error.message : 'No pudimos gestionar el acceso.');}
    finally{setBusy(false);}
  }
  return <details className="g-disclosure">
    <summary>Prototipo QR de cuotas</summary>
    <form className="g-form" onSubmit={event=>{
      event.preventDefault();
      const data=new FormData(event.currentTarget);
      if(data.get('temporary')!=='on'&&!window.confirm('¿Emitir un QR permanente? Esto revoca el anterior de esta modalidad.'))return;
      void change('issue',{mode:String(data.get('mode')),temporary:data.get('temporary')==='on'});
    }}>
      <p>El código permite simular un pago de este domicilio. Puedes reemplazarlo si se pierde.</p>
      <label>Qué puede consultar<select name="mode"><option value="current">A · Solo el período actual</option><option value="pending">B · Selección de períodos pendientes</option></select></label>
      <label className="g-checkbox"><input type="checkbox" name="temporary" /> Emitir enlace temporal de una hora</label>
      <div className="g-tools-actions"><button className="g-button" disabled={busy}>Emitir o reemplazar acceso</button><button type="button" className="g-button g-secondary" disabled={busy} onClick={()=>void change('list')}>Ver accesos</button></div>
    </form>
    {message&&<p role="status">{message}</p>}
    {access&&<div className="g-qr">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={access.image} alt="QR de acceso al prototipo de cuotas" width={220} height={220} />
      <div className="g-tools-actions"><a href={access.image} download="juntapp-cuotas-demo.png">Descargar QR</a><a href={access.href} target="_blank" rel="noreferrer">Abrir acceso de prueba</a><button type="button" className="g-button g-secondary" onClick={async()=>{
        try{await navigator.clipboard.writeText(access.href);setMessage('Enlace copiado.');}
        catch{setMessage('No se pudo copiar el enlace. Puedes usar Abrir acceso de prueba.');}
      }}>Copiar enlace</button></div>
    </div>}
    {listed&&<ul className="g-history">{listed.length===0&&<li>Este domicilio aún no tiene accesos.</li>}{listed.map(pass=>{
      const {active}=pass;
      return <li key={pass.id}><strong>{pass.mode==='current'?'Período actual':'Selección de pendientes'}</strong> · {pass.expires_at?'Temporal':'Permanente'} · {pass.revoked_at?'Revocado':active?'Vigente':'Vencido'} {active&&<button type="button" className="g-button g-secondary" disabled={busy} onClick={()=>void change('revoke',{pass:pass.id})}>Revocar</button>}</li>;
    })}</ul>}
  </details>;
}
