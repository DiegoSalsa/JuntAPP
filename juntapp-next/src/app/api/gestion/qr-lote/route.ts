import { createHash, randomBytes } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { toDataURL } from 'qrcode';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { qrDemoEnabled, qrDemoSameOrigin } from '@/lib/junta-v2';
import { rateLimit } from '@/lib/rate-limit';
import type { Mandate } from '@/lib/junta-v2';

const requestData = z.object({
  junta:z.uuid(),mode:z.enum(['current','pending']),
  households:z.array(z.uuid()).min(1).max(25).refine(values=>new Set(values).size===values.length),
});
const headers = {'cache-control':'private, no-store','referrer-policy':'no-referrer'};
const problem = (error:string,status:number) => NextResponse.json({error},{status,headers});

export async function POST(request:NextRequest) {
  if (!qrDemoEnabled()) return problem('La emisión de prueba requiere un entorno local.',404);
  if (!qrDemoSameOrigin(request)) return problem('Solicitud no autorizada.',403);
  const parsed = requestData.safeParse(await request.json().catch(()=>null));
  if (!parsed.success) return problem('Selecciona de 1 a 25 domicilios distintos.',400);

  const supabase = await createClient();
  const {data:{user}} = await supabase.auth.getUser();
  if (!user) return problem('Sesión requerida.',401);
  const {junta,households,mode} = parsed.data;
  const {data:mandates} = await supabase.rpc('my_junta_mandates');
  const mandate = ((mandates??[]) as Mandate[]).find(item=>item.junta_id===junta&&item.capabilities.includes('qr.manage'));
  if (!mandate) return problem('Tu cargo no autoriza la emisión.',403);
  if (!(await rateLimit('demo:qr-batch:'+user.id,6,60000)).allowed) return problem('Espera antes de emitir otro lote.',429);

  const {data:addresses,error} = await createAdminClient().from('households').select('id,address')
    .eq('junta_id',junta).in('id',households);
  if (error||addresses?.length!==households.length) return problem('Algún domicilio ya no está en esta junta.',404);
  const origin = request.headers.get('origin')!;
  const batch = await Promise.all(addresses.map(async home=>{
    const secret = randomBytes(32).toString('base64url');
    const link = new URL('/junta/'+encodeURIComponent(mandate.slug)+'/pagar',origin);
    link.hash = secret;
    return { address:home.address,link:link.href,image:await toDataURL(link.href,{width:256,margin:4}),
      digest:createHash('sha256').update(secret).digest('hex'),household:home.id };
  }));
  const result = await supabase.rpc('pilot_issue_qr_batch',{p_junta:junta,p_mode:mode,
    p_entries:batch.map(({household,digest})=>({household,digest}))});
  if (result.error) return problem('La emisión se detuvo. Revisa tus permisos y los domicilios seleccionados.',result.error.code==='42501'?403:409);
  return NextResponse.json({entries:batch.map(({address,link,image})=>({address,link,image}))},{headers});
}
