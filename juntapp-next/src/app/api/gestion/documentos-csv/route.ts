import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { hasJuntaCapability } from '@/lib/junta-access';
import { uuidPattern } from '@/lib/junta-v2';
import { csvCell } from '@/lib/directory-csv';

export async function GET(request:NextRequest){
  const junta=request.nextUrl.searchParams.get('junta')??'';
  if(!uuidPattern.test(junta)) return new NextResponse(null,{status:404});
  const client=await createClient();
  const {data:{user}}=await client.auth.getUser();
  if(!user) return new NextResponse(null,{status:401});
  if(!(await hasJuntaCapability(client,junta,'documents.manage'))) return new NextResponse(null,{status:403});
  const rows=['Título;Categoría;Fecha de registro;Estado'];
  for(let offset=0;offset<5000;offset+=200){
    const {data,error,count}=await client.from('office_documents')
      .select('title,category,created_at,archived_at,published_version',{count:'exact'})
      .eq('junta_id',junta).order('created_at').order('id').range(offset,offset+199);
    if(error || !(await hasJuntaCapability(client,junta,'documents.manage'))) return new NextResponse(null,{status:403});
    if((count??0)>5000) return NextResponse.json({error:'Hay más de 5.000 documentos. El inventario requiere una exportación administrativa.'},{status:422});
    for(const row of data??[]) rows.push([row.title,row.category,row.created_at,row.archived_at?'Archivado':row.published_version?'Publicado':'Privado'].map(csvCell).join(';'));
    if((data?.length??0)<200) break;
  }
  return new NextResponse('\uFEFF'+rows.join('\r\n'),{headers:{
    'content-type':'text/csv; charset=utf-8','content-disposition':'attachment; filename="documentos-juntapp.csv"',
    'cache-control':'private, no-store','x-content-type-options':'nosniff',
  }});
}
