import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { rateLimit } from '@/lib/rate-limit';
import { boardRoleUpdateSchema, coherentBoardFields, mapBoardRoleDbError } from '@/lib/board-role';
import { resolveJuntaAccess } from '@/lib/junta-access';

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const targetId = (await params).id;
  if (!z.uuid().safeParse(targetId).success) {
    return NextResponse.json({ error: 'Identificador inválido.' }, { status: 400 });
  }

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Debes iniciar sesión.' }, { status: 401 });
  if (!(await rateLimit('board-role:' + user.id, 20, 60_000)).allowed) {
    return NextResponse.json({ error: 'Espera un momento antes de cambiar otro cargo.' }, { status: 429 });
  }
  const parsed = boardRoleUpdateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Selecciona un cargo válido de directiva.' }, { status: 400 });

  const junta = await resolveJuntaAccess(supabase, user.id, 'mandates.manage', parsed.data.juntaId);
  if (!junta) return NextResponse.json({ error: 'Solo Presidencia puede administrar cargos.' }, { status: 403 });
  const { data: candidates, error: candidatesError } = await supabase.rpc('junta_mandate_candidates', { p_junta: junta });
  if (candidatesError) return NextResponse.json({ error: 'No pudimos verificar la cuenta.' }, { status: 403 });
  const target = candidates?.find((row: { account_id: string }) => row.account_id === targetId);
  if (!target) return NextResponse.json({ error: 'Cuenta no encontrada en esta junta.' }, { status: 404 });
  if (targetId === user.id) return NextResponse.json({ error: 'Usa el traspaso de Presidencia para cambiar tu cargo.' }, { status: 409 });

  const { error } = await supabase.rpc('change_junta_mandate', {
    p_junta: junta, p_account: targetId, p_position: parsed.data.boardPosition,
  });
  if (error) {
    const status = error.code === '42501' ? 403 : error.code === '23505' ? 409 : 400;
    return NextResponse.json({ error: mapBoardRoleDbError(error) }, { status });
  }

  const fields = coherentBoardFields(parsed.data.boardPosition);
  return NextResponse.json({ id: targetId, name: target.name, role: fields.role, boardPosition: fields.board_position });
}
