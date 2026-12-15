import { NextResponse } from 'next/server';
import { z } from 'zod';
import { resolveJuntaAccess } from '@/lib/junta-access';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { rateLimit } from '@/lib/rate-limit';

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Debes iniciar sesión.' }, { status: 401 });
  if (!(await rateLimit(`mercadopago-disconnect:${user.id}`, 3, 60_000)).allowed) {
    return NextResponse.json({ error: 'Espera un momento antes de reintentar.' }, { status: 429 });
  }
  const requested = new URL(request.url).searchParams.get('junta');
  if (requested && !z.uuid().safeParse(requested).success) return NextResponse.json({ error: 'Junta inválida.' }, { status: 400 });
  const junta = await resolveJuntaAccess(supabase, 'finance.connect', requested ?? undefined);
  if (!junta) {
    return NextResponse.json({ error: 'Solo la presidencia puede desconectar Mercado Pago.' }, { status: 403 });
  }
  const { error } = await createAdminClient(user.id).rpc('disconnect_mercadopago_junta_account', {
    p_junta_id: junta,
    p_actor_id: user.id,
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ disconnected: true });
}
