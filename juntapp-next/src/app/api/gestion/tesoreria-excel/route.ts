import { NextRequest, NextResponse } from 'next/server';
import writeXlsxFile, { type Row } from 'write-excel-file/node';
import { createClient } from '@/lib/supabase/server';
import { uuidPattern } from '@/lib/junta-v2';
import { gridArgs, monthLabel, sourceLabel, states, treasuryQuery, type Grid } from '@/lib/pilot-treasury';

const cap = 2000;
const heading = (value:string) => ({value,fontWeight:'bold' as const,backgroundColor:'#031636',textColor:'#FFFFFF'});
const amount = (value:number) => ({value,format:'"$"#,##0'});

export async function GET(request:NextRequest) {
  const query = request.nextUrl.searchParams;
  const junta = query.get('junta') ?? '';
  if (!uuidPattern.test(junta)) return NextResponse.json({error:'Junta no encontrada.'},{status:404});
  const client = await createClient();
  const {data:{user}} = await client.auth.getUser();
  if (!user) return NextResponse.json({error:'Sesión requerida.'},{status:401});
  const { data: allowed } = await client.rpc('junta_can', { p_junta: junta, p_capability: 'finance.export' });
  if (!allowed) return NextResponse.json({error:'No puedes descargar este informe.'},{status:403});
  const filters = treasuryQuery(Object.fromEntries(query));
  const page = 100;
  const first = await client.rpc('pilot_treasury_grid',gridArgs(junta,filters,0,page));
  if (first.error) return NextResponse.json({error:'No puedes descargar este informe.'},{status:first.error.code==='42501'?403:400});
  const grid = first.data as Grid;
  if (grid.total>cap) return NextResponse.json({error:'Acota los filtros a 2.000 domicilios por archivo.'},{status:422});
  const detail:Row[] = [['Domicilio','Calle','Habitantes','Período','Estado','Monto CLP','Origen'].map(heading)];
  const matrix:Row[] = [['Domicilio','Habitantes',...grid.periods.map(monthLabel)].map(heading)];
  const pages = Math.ceil(grid.total/page);
  for (let index=0; index<Math.max(1,pages); index++) {
    const result = index===0 ? first : await client.rpc('pilot_treasury_grid',gridArgs(junta,filters,index*page,page));
    if (result.error) return NextResponse.json({error:'La exportación se interrumpió.'},{status:409});
    for (const home of (result.data as Grid).rows) {
      matrix.push([home.address,home.residents,...home.cells.map(cell=>[states[cell.state],sourceLabel(cell.source)].filter(Boolean).join(' · '))]);
      for (const cell of home.cells) detail.push([home.address,home.street,home.residents,cell.period.slice(0,7),
        states[cell.state],cell.state==='unrecorded'?null:amount(cell.amount),sourceLabel(cell.source)]);
    }
  }

  const summary:Row[] = [
    ['Concepto','Monto CLP'].map(heading),
    ['Cuotas pagadas',amount(grid.summary.paid_amount)],
    ['Pagos acreditados en JuntAPP',amount(grid.summary.accredited_amount)],
    ['Pagos históricos importados',amount(grid.summary.historical_amount)],
    ['Vencidas',amount(grid.summary.overdue_amount)],
    ['Pendientes del mes',amount(grid.summary.current_amount)],
    ['Futuras sin pagar',amount(grid.summary.future_amount)],
    ['En proceso',amount(grid.summary.processing_amount)],
  ];
  const result = await writeXlsxFile([
    {sheet:'Cuadrícula',data:matrix,showGridLines:false,columns:[{width:38},{width:14},...grid.periods.map(()=>({width:24}))]},
    {sheet:'Detalle',data:detail,showGridLines:false,columns:[{width:38},{width:24},{width:12},{width:13},{width:15},{width:17},{width:16}]},
    {sheet:'Recaudación',data:summary,showGridLines:false,columns:[{width:34},{width:21}]},
  ]).toBuffer();
  return new NextResponse(new Uint8Array(result),{headers:{
    'content-type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'content-disposition':'attachment; filename="cuotas-juntapp.xlsx"',
    'cache-control':'private, no-store','x-content-type-options':'nosniff',
  }});
}
