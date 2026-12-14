'use server';

import { revalidatePath } from 'next/cache';
import { randomUUID } from 'node:crypto';
import { createClient } from '@/lib/supabase/server';
import { requireMandate, safeDirectoryError, uuidPattern } from '@/lib/junta-v2';

export type Result = { error?: string; message?: string; href?: string };
const value = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

export async function saveMember(junta: string, id: string | null, _state: Result, form: FormData): Promise<Result> {
  await requireMandate(junta, 'roster.write');
  const client = await createClient();
  const fields = Object.fromEntries(['name','rut','email','phone','registration_number','joined_on','household_id'].map(key => [key, value(form,key)]));
  const { data, error } = await client.rpc('directory_save_member', {p_junta:junta,p_id:id,p_fields:fields});
  if (error) return {error:safeDirectoryError(error)};
  revalidatePath('/gestion/' + junta);
  return {message: id ? 'Ficha actualizada.' : 'Socio inscrito.', ...(id ? {} : {href:'/gestion/'+junta+'?s=socios&id='+data})};
}

export async function endMember(junta: string, id: string, _state: Result, form: FormData): Promise<Result> {
  await requireMandate(junta, 'roster.write');
  const { error } = await (await createClient()).rpc('directory_end_membership',{p_junta:junta,p_id:id,p_reason:value(form,'reason')});
  if (error) return {error:safeDirectoryError(error)};
  revalidatePath('/gestion/'+junta);
  return {message:'Baja registrada. El historial permanece disponible.'};
}

export async function saveHome(junta: string, id: string | null, _state: Result, form: FormData): Promise<Result> {
  await requireMandate(junta, 'homes.write');
  const { data,error } = await (await createClient()).rpc('directory_save_household',{
    p_junta:junta,p_id:id,p_address:value(form,'address'),p_unit:value(form,'unit'),
  });
  if (error) return {error:safeDirectoryError(error)};
  revalidatePath('/gestion/'+junta);
  return {message:id ? 'Domicilio actualizado.' : 'Domicilio registrado.', ...(id ? {} : {href:'/gestion/'+junta+'?s=domicilios&id='+data})};
}

export async function saveMandate(junta: string, _state: Result, form: FormData): Promise<Result> {
  await requireMandate(junta, 'mandates.manage');
  const account=value(form,'account');
  if (!uuidPattern.test(account)) return {error:'Selecciona una cuenta de esta junta.'};
  const role=value(form,'position') || null;
  const expiry=value(form,'expiry');
  if (role==='presidente' && value(form,'confirm')!=='on') return {error:'Confirma el traspaso antes de asignar Presidencia.'};
  const { error } = await (await createClient()).rpc('change_junta_mandate',{
    p_junta:junta,p_account:account,p_position:role,p_expires_at:role && expiry ? expiry+' 23:59:59 America/Santiago' : null,
  });
  if (error) return {error:safeDirectoryError(error)};
  revalidatePath('/gestion/'+junta);
  return {message:role ? 'Cargo actualizado.' : 'Permiso revocado.'};
}

export async function savePortalEntry(junta: string, id: string | null, _state: Result, form: FormData): Promise<Result> {
  const mandate=await requireMandate(junta, 'portal.edit');
  const file=form.get('document');
  const title=value(form,'title');
  const kind=value(form,'kind');
  const body=value(form,'body');
  const eventOn=value(form,'event_on') || null;
  const published=value(form,'published')==='on';
  if (published && !mandate.capabilities.includes('portal.publish')) return {error:'Publicar requiere autorización de Presidencia.'};
  if (!['activity','benefit','board','transparency'].includes(kind) || title.length<2 || title.length>160 || body.length>3000) return {error:'Completa la sección, el título y los campos válidos.'};
  const client=await createClient();
  const { data: entitled }=await client.rpc('portal_entitled',{p_junta:junta});
  if (!entitled) return {error:'El sitio web no está habilitado para esta junta.'};
  let documentPath: string | undefined;
  if (file instanceof File && file.size>0) {
    if (kind!=='transparency' || file.size>8*1024*1024 || new TextDecoder().decode(await file.slice(0,5).arrayBuffer())!=='%PDF-') return {error:'Adjunta un PDF de hasta 8 MB solo en Transparencia.'};
    documentPath=junta+'/'+randomUUID()+'.pdf';
    const { error }=await client.storage.from('portal-docs').upload(documentPath,file,{contentType:'application/pdf'});
    if (error) return {error:'No se pudo guardar el PDF.'};
  }
  const fields={junta_id:junta,kind,title,body,event_on:eventOn,published,...(documentPath ? {document_path:documentPath} : {})};
  const query=id ? client.from('portal_entries').update(fields).eq('id',id).eq('junta_id',junta) : client.from('portal_entries').insert(fields);
  const { data,error }=await query.select('id').maybeSingle();
  if (error || !data) return {error:error ? safeDirectoryError(error) : 'La publicación ya no está disponible.'};
  revalidatePath('/gestion/'+junta);
  revalidatePath('/junta/'+mandate.slug);
  return {message:published ? 'Contenido publicado.' : 'Borrador guardado.'};
}

export async function removePortalEntry(junta: string, id: string): Promise<Result> {
  const mandate=await requireMandate(junta,'portal.edit');
  const {data,error}=await (await createClient()).from('portal_entries').delete().eq('id',id).eq('junta_id',junta).select('id');
  if (error || data?.length!==1) return {error:'No tienes permiso para retirar este contenido.'};
  revalidatePath('/gestion/'+junta);
  revalidatePath('/junta/'+mandate.slug);
  return {message:'Contenido retirado.'};
}
