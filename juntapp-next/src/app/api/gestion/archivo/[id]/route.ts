import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { downloadOfficeFile } from '@/lib/office-files';
import { uuidPattern } from '@/lib/junta-v2';

export async function GET(request:NextRequest,{params}:{params:Promise<{id:string}>}){
  const {id}=await params;
  if (!uuidPattern.test(id)) return new Response(null,{status:404});
  const search=request.nextUrl.searchParams;
  const slug=search.get('portal');
  const client=await createClient();
  if (slug && /^[a-z0-9-]{1,120}$/.test(slug)){
    const {data}=await client.rpc('office_public_file',{p_slug:slug,p_document:id});
    const file=data?.[0];
    return file ? downloadOfficeFile(file.storage_path,file.original_name) : new Response(null,{status:404});
  }
  const junta=search.get('junta')??'';
  const section=search.get('seccion');
  if(!uuidPattern.test(junta) || (section!=='caja'&&section!=='secretaria')) return new Response(null,{status:404});
  const {data:{user}}=await client.auth.getUser();
  if(!user) return new Response(null,{status:401});
  const {data}=await client.from(section==='caja'?'office_cash_files':'office_document_versions')
    .select('storage_path,original_name').eq('id',id).eq('junta_id',junta).maybeSingle();
  return data ? downloadOfficeFile(data.storage_path,data.original_name) : new Response(null,{status:404});
}
