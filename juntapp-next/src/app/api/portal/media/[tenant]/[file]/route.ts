import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { uuidPattern } from '@/lib/junta-v2';

export async function GET(_request:Request,{params}:{params:Promise<{tenant:string;file:string}>}){
  const {tenant,file}=await params;
  if(!uuidPattern.test(tenant)||!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,150}$/.test(file))return new NextResponse(null,{status:404});
  const client=await createClient();
  const {data:isPublic}=await client.rpc('portal_public_media',{p_junta:tenant,p_file:file});
  if(!isPublic){
    const {data:{user}}=await client.auth.getUser();
    if(!user)return new NextResponse(null,{status:404});
    const {data:canPreview}=await client.rpc('junta_can',{p_junta:tenant,p_capability:'portal.edit'});
    if(!canPreview)return new NextResponse(null,{status:404});
  }
  const {data,error}=await createAdminClient().storage.from('website-media').download(tenant+'/'+file);
  if(error||!data||!/^image\/(jpeg|png|webp|gif)$/.test(data.type))return new NextResponse(null,{status:404});
  return new NextResponse(data.stream(),{headers:{'content-type':data.type,'cache-control':'private, no-store','x-content-type-options':'nosniff'}});
}
