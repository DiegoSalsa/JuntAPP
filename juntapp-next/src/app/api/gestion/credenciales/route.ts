import { createHash, randomBytes } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { qrDemoEnabled, qrDemoSameOrigin, safeDirectoryError } from '@/lib/junta-v2';
import { rateLimit } from '@/lib/rate-limit';

const schema=z.object({junta:z.uuid(),household:z.uuid(),operation:z.enum(['list','issue','revoke']),mode:z.enum(['current','pending']).optional(),temporary:z.boolean().optional(),pass:z.uuid().optional()});

export async function POST(request:NextRequest){
  const headers={'cache-control':'no-store','referrer-policy':'no-referrer'};
  if(!qrDemoEnabled())return NextResponse.json({error:'El prototipo requiere el entorno local.'},{status:404,headers});
  if(!qrDemoSameOrigin(request))return NextResponse.json({error:'Solicitud no autorizada.'},{status:403,headers});
  const parsed=schema.safeParse(await request.json().catch(()=>null));
  if(!parsed.success)return NextResponse.json({error:'Solicitud inválida.'},{status:400,headers});
  const input=parsed.data;
  const supabase=await createClient();
  const {data:{user}}=await supabase.auth.getUser();
  if(!user)return NextResponse.json({error:'Sesión requerida.'},{status:401,headers});
  const {data:allowed}=await supabase.rpc('junta_can',{p_junta:input.junta,p_capability:'qr.manage'});
  if(!allowed)return NextResponse.json({error:'Acceso no autorizado.'},{status:403,headers});
  if(input.operation!=='list'&&!(await rateLimit('demo:issue:'+user.id,30,60000)).allowed)return NextResponse.json({error:'Espera un momento antes de emitir otro acceso.'},{status:429,headers});
  const secret=input.operation==='issue'?randomBytes(32).toString('base64url'):null;
  const {data,error}=await supabase.rpc('manage_pay_pass',{
    p_junta:input.junta,p_household:input.household,p_operation:input.operation,p_mode:input.mode??null,
    p_digest:secret?createHash('sha256').update(secret).digest('hex'):null,p_temporary:input.temporary??false,p_pass:input.pass??null,
  });
  if(error)return NextResponse.json({error:safeDirectoryError(error)},{status:error.code==='42501'?403:400,headers});
  return NextResponse.json({data,...(secret?{secret}:{})},{headers});
}
