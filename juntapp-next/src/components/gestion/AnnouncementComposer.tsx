'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';

export default function AnnouncementComposer({junta}:{junta:string}){
  const [saving,setSaving]=useState(false);
  const [message,setMessage]=useState('');
  const [failed,setFailed]=useState(false);
  const router=useRouter();
  return <form className="g-form" action={async form=>{
    setSaving(true);setMessage('');setFailed(false);
    try{
      const response=await fetch('/api/announcements',{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({...Object.fromEntries(form),juntaId:junta})});
      if(!response.ok){const body=await response.json();throw new Error(body.error??'No pudimos publicar.');}
      setMessage('Comunicado publicado.');
      router.refresh();
    }catch(error){setFailed(true);setMessage(error instanceof Error?error.message:'No pudimos publicar.');}
    finally{setSaving(false);}
  }}>
    <div className="g-fields"><label>Título<input name="title" minLength={5} maxLength={160} required/></label>
      <label>Categoría<select name="category"><option value="general">General</option><option value="asamblea">Asamblea</option><option value="beneficio">Beneficio</option><option value="urgente">Urgente</option></select></label>
      <label>Mensaje<textarea name="content" minLength={10} maxLength={4000} required/></label>
    </div>
    <button type="submit" className="g-button" disabled={saving}>{saving?'Publicando…':'Publicar comunicado'}</button>
    {message&&<p role={failed?'alert':'status'} className={failed?'g-alert':'g-success'}>{message}</p>}
  </form>;
}
