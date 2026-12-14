import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { csvCell } from '@/lib/directory-csv';
import { uuidPattern } from '@/lib/junta-v2';

export async function GET(request:NextRequest){
  const url=request.nextUrl;
  const junta=url.searchParams.get('junta')??'';
  if(!uuidPattern.test(junta))return NextResponse.json({error:'Junta no encontrada'},{status:404});
  const supabase=await createClient();
  const {data:{user}}=await supabase.auth.getUser();
  if(!user)return NextResponse.json({error:'Sesión requerida'},{status:401});
  const {data:allowed}=await supabase.rpc('junta_can',{p_junta:junta,p_capability:'roster.export'});
  if(!allowed)return NextResponse.json({error:'Acceso no autorizado'},{status:403});
  const rows=['Nombre;RUT;Correo;Teléfono;Incorporación;Inscripción;Domicilio;Estado'];
  const range=100;
  for(let offset=0;offset<=10000;offset+=range){
    const {data,error}=await supabase.rpc('directory_page',{p_junta:junta,p_kind:'members',
      p_query:url.searchParams.get('q')??'',p_state:url.searchParams.get('status')??'all',p_offset:offset,p_limit:range});
    if(error)return NextResponse.json({error:'No se pudo completar la exportación'},{status:403});
    if(data.total>10000)return NextResponse.json({error:'Aplica filtros para exportar hasta 10.000 socios por archivo'},{status:422});
    for(const item of data.rows)rows.push([item.name,item.rut,item.email,item.phone,item.joined_on,item.registration_number,item.address,item.ended_at?'Histórico':'Activo'].map(csvCell).join(';'));
    if(data.rows.length<range)break;
  }
  return new NextResponse('\uFEFF'+rows.join('\r\n'),{
    headers:{'content-type':'text/csv; charset=utf-8','content-disposition':'attachment; filename="socios-juntapp.csv"','cache-control':'private, no-store','x-content-type-options':'nosniff'},
  });
}
