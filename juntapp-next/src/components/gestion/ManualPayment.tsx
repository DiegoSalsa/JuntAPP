'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

export default function ManualPayment({ household, defaultMonth }: {household:string; defaultMonth:string}) {
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState('');
  const router=useRouter();
  return <form className="g-form" onSubmit={async event=>{
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    setBusy(true); setStatus('');
    try {
      const response=await fetch('/api/dues/manual',{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({householdId:household,action:form.get('action'),method:form.get('method'),periods:[String(form.get('month'))+'-01']})});
      const result=await response.json();
      if(!response.ok) throw new Error(result.error ?? 'No pudimos registrar el cambio.');
      setStatus('Cambio registrado en Tesorería.');
      router.refresh();
    } catch(error) { setStatus(error instanceof Error ? error.message : 'El servicio no está disponible.'); }
    finally {setBusy(false);}
  }}>
    <label>Período<input type="month" name="month" defaultValue={defaultMonth} required /></label>
    <label>Acción<select name="action"><option value="paid">Registrar pago</option><option value="pending">Revertir pago manual</option></select></label>
    <label>Medio<select name="method"><option value="cash">Efectivo</option><option value="transfer">Transferencia</option><option value="other">Otro</option></select></label>
    <button className="g-button" disabled={busy}>{busy ? 'Registrando…' : 'Confirmar en Tesorería'}</button>
    {status && <p role="status">{status}</p>}
  </form>;
}
