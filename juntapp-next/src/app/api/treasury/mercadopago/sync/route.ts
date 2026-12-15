import { NextResponse } from 'next/server';
import { z } from 'zod';
import { resolveJuntaAccess } from '@/lib/junta-access';
import { createClient } from '@/lib/supabase/server';
import { rateLimit } from '@/lib/rate-limit';
import { syncMercadoPagoTreasury } from '@/lib/mercadopago-treasury';

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Debes iniciar sesión.' }, { status: 401 });
  if (!(await rateLimit(`treasury-sync:${user.id}`, 4, 60_000)).allowed) {
    return NextResponse.json({ error: 'Espera un momento antes de sincronizar nuevamente.' }, { status: 429 });
  }

  const requested = new URL(request.url).searchParams.get('junta');
  if (requested && !z.uuid().safeParse(requested).success) return NextResponse.json({ error: 'Junta inválida.' }, { status: 400 });
  const junta = await resolveJuntaAccess(supabase, 'finance.reconcile', requested ?? undefined);
  if (!junta) {
    return NextResponse.json({ error: 'Solo Presidencia o Tesorería pueden sincronizar la cuenta.' }, { status: 403 });
  }

  try {
    const result = await syncMercadoPagoTreasury(junta);
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'No fue posible sincronizar Mercado Pago.' }, { status: 502 });
  }
}
