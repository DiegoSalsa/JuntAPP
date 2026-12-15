'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { requireMandate, safeDirectoryError } from '@/lib/junta-v2';
import { discardStagedOfficeFile, stageOfficeFile } from '@/lib/office-files';
import type { Result } from './actions';

export async function saveOfficeDocument(junta: string, id: string | null, _state: Result, form: FormData): Promise<Result> {
  await requireMandate(junta,'documents.manage');
  const fields=z.object({title:z.string().trim().min(3).max(160),category:z.string().trim().min(2).max(70)}).safeParse(Object.fromEntries(form));
  if(!fields.success) return {error:'Completa el título y la categoría.'};
  const client=await createClient();
  try {
    const file=await stageOfficeFile(client,junta,'secretaria',form.get('archivo'));
    const {data,error}=await client.rpc('office_save_document',{p_junta:junta,p_id:id,p_title:fields.data.title,
      p_category:fields.data.category,p_path:file.storagePath,p_name:file.name});
    if(error) {
      // Clean up declared business failures. A network interruption might have
      // committed the metadata, so keep private uploads for reconciliation.
      if(error.code==='42501'||error.code==='22023'||error.code==='P0002'||error.code==='23514') await discardStagedOfficeFile(file.storagePath);
      return {error:safeDirectoryError(error)};
    }
    revalidatePath('/gestion/'+junta);
    return {message:'Versión guardada.',href:'/gestion/'+junta+'?s=documentos&id='+data};
  } catch(error) {return {error:error instanceof Error?error.message:'No pudimos guardar el archivo.'};}
}

export async function changeOfficeDocument(junta:string,id:string,action:'publish'|'withdraw'|'archive'|'restore',version:string|null):Promise<Result>{
  const mandate=await requireMandate(junta,'documents.manage');
  if((action==='publish'||action==='withdraw')&&!mandate.capabilities.includes('portal.publish')) return {error:'Tu mandato no permite publicar este documento.'};
  const {error}=await (await createClient()).rpc('office_document_state',{p_junta:junta,p_id:id,p_action:action,p_version:version});
  if(error) return {error:safeDirectoryError(error)};
  revalidatePath('/gestion/'+junta);
  revalidatePath('/junta/'+mandate.slug);
  return {message:'Estado del documento actualizado.'};
}

export async function attachCashFile(junta:string,movement:number,_state:Result,form:FormData):Promise<Result>{
  await requireMandate(junta,'finance.ledger');
  const client=await createClient();
  try {
    const file=await stageOfficeFile(client,junta,'caja',form.get('archivo'));
    const {error}=await client.rpc('office_attach_cash_file',{p_junta:junta,p_movement:movement,p_path:file.storagePath,p_name:file.name});
    if(error) {
      if(['42501','22023','23503'].includes(error.code)) await discardStagedOfficeFile(file.storagePath);
      return {error:safeDirectoryError(error)};
    }
    revalidatePath('/gestion/'+junta);
    return {message:'Adjunto privado guardado.'};
  } catch(error) {return {error:error instanceof Error?error.message:'No pudimos adjuntar el archivo.'};}
}

export async function reverseCash(junta:string,movement:number,_state:Result,form:FormData):Promise<Result>{
  await requireMandate(junta,'finance.reverse');
  const reason=z.string().trim().min(5).max(200).safeParse(form.get('motivo'));
  if(!reason.success) return {error:'Indica un motivo de al menos cinco caracteres.'};
  const {error}=await (await createClient()).rpc('office_reverse_cash_movement',{p_junta:junta,p_original:movement,p_reason:reason.data});
  if(error) return {error:safeDirectoryError(error)};
  revalidatePath('/gestion/'+junta);
  return {message:'Reversión registrada en el libro de caja.'};
}

export async function saveCashReport(junta:string,_state:Result,form:FormData):Promise<Result>{
  await requireMandate(junta,'finance.ledger');
  const parsed=z.object({title:z.string().trim().min(3).max(160),start:z.iso.date(),end:z.iso.date(),notes:z.string().max(2000)})
    .safeParse(Object.fromEntries(form));
  if(!parsed.success) return {error:'Completa el título, las fechas y las observaciones.'};
  const {title,start,end,notes}=parsed.data;
  const {data,error}=await (await createClient()).rpc('office_save_report_draft',{
    p_junta:junta,p_title:title,p_from:start,p_to:end,p_detail:form.get('detail')==='on',p_notes:notes,
  });
  if(error) return {error:safeDirectoryError(error)};
  revalidatePath('/gestion/'+junta);
  return {message:'Rendición preliminar guardada.',href:'/gestion/'+junta+'?s=cuotas&vista=rendiciones&id='+data};
}

export async function adjustDueRate(junta:string,_state:Result,form:FormData):Promise<Result>{
  await requireMandate(junta,'finance.settings');
  const parsed=z.coerce.number().int().min(500).max(1_000_000).safeParse(form.get('monto'));
  if(!parsed.success) return {error:'Indica un monto entre $500 y $1.000.000.'};
  const {data,error}=await (await createClient()).from('juntas').update({monthly_due_amount:parsed.data})
    .eq('id',junta).select('id').maybeSingle();
  if(error||!data) return {error:'Tu mandato ya no permite actualizar la tarifa.'};
  revalidatePath('/gestion/'+junta);
  return {message:'Tarifa actualizada para las cuotas que correspondan.'};
}
