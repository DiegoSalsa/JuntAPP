import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { resolveJuntaAccess } from '@/lib/junta-access';
import { rateLimit } from '@/lib/rate-limit';

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const targetId = (await params).id;
  if (!z.uuid().safeParse(targetId).success) return NextResponse.json({ error: 'Identificador inválido.' }, { status: 400 });
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Debes iniciar sesión.' }, { status: 401 });
  if (!(await rateLimit(`delete-member:${user.id}`, 5, 60_000)).allowed) {
    return NextResponse.json({ error: 'Espera un momento antes de eliminar otro vecino.' }, { status: 429 });
  }
  if (targetId === user.id) return NextResponse.json({ error: 'No puedes eliminar tu propia cuenta desde el padrón.' }, { status: 400 });

  const requested = new URL(request.url).searchParams.get('junta');
  if (requested && !z.uuid().safeParse(requested).success) return NextResponse.json({ error: 'Junta inválida.' }, { status: 400 });
  const junta = await resolveJuntaAccess(supabase, 'roster.write', requested ?? undefined);
  if (!junta) return NextResponse.json({ error: 'No tienes permiso para dar de baja a socios.' }, { status: 403 });
  const { data: name, error } = await supabase.rpc('deactivate_legacy_member', { p_junta: junta, p_account: targetId });
  if (error) {
    const status = error.code === '42501' ? 403 : error.code === 'P0002' ? 404 : 409;
    return NextResponse.json({ error: status === 404 ? 'Socio no encontrado en tu junta.' : error.message }, { status });
  }
  return NextResponse.json({ deactivated: true, name });
}
