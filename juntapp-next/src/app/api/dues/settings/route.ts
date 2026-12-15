import { NextResponse } from 'next/server';
import { z } from 'zod';
import { resolveJuntaAccess } from '@/lib/junta-access';
import { createClient } from '@/lib/supabase/server';
import { rateLimit } from '@/lib/rate-limit';
import { currentChileBillingPeriod } from '@/lib/billing-period';

const settingsSchema = z.object({ juntaId: z.uuid().optional(), amount: z.number().int().min(500).max(1_000_000) });

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Debes iniciar sesión.' }, { status: 401 });
  if (!(await rateLimit(`dues-settings:${user.id}`, 10, 60_000)).allowed) {
    return NextResponse.json({ error: 'Espera un momento antes de reintentar.' }, { status: 429 });
  }
  const parsed = settingsSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Ingresa un monto entre $500 y $1.000.000.' }, { status: 400 });
  const junta = await resolveJuntaAccess(supabase, 'finance.settings', parsed.data.juntaId);
  if (!junta) {
    return NextResponse.json({ error: 'Selecciona una junta en la que puedas administrar las tarifas.' }, { status: 403 });
  }
  const { data, error } = await supabase.from('juntas').update({ monthly_due_amount: parsed.data.amount }).eq('id', junta).select('id').maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  if (!data) return NextResponse.json({ error: 'Tu cargo ya no permite cambiar la tarifa.' }, { status: 403 });
  return NextResponse.json({ amount: parsed.data.amount, effectiveFrom: `${currentChileBillingPeriod()}-01` });
}
