import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { uuidPattern } from '@/lib/junta-v2';

export async function GET(_request:Request,{params}:{params:Promise<{id:string}>}){
  const {id}=await params;
  if(!uuidPattern.test(id))return new NextResponse(null,{status:404});
  const {data:path,error}=await (await createClient()).rpc('portal_public_document',{p_id:id});
  if(error||!path)return new NextResponse(null,{status:404});
  const {data,error:storageError}=await createAdminClient().storage.from('portal-docs').download(path);
  if(storageError||!data)return new NextResponse(null,{status:404});
  return new NextResponse(data.stream(),{headers:{'content-type':'application/pdf','content-disposition':'attachment; filename="transparencia.pdf"',
    'cache-control':'private, no-store','x-content-type-options':'nosniff'}});
}
