import { NextResponse } from 'next/server';
import { z } from 'zod';
import { cleanRUT, validateRUT } from '@/lib/utils';
import { rateLimit } from '@/lib/rate-limit';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { authActionUrl, publicAppUrl, sendTransactionalEmail } from '@/lib/email';
import { membershipInviteTemplate } from '@/lib/email-templates';
import { assignableBoardPositionSchema } from '@/lib/board-role';
import { resolveJuntaAccess } from '@/lib/junta-access';

const memberSchema = z.object({
  juntaId: z.uuid().optional(),
  name: z.string().trim().min(3).max(160),
  rut: z.string().trim().refine(validateRUT, 'RUT inválido'),
  address: z.string().trim().min(3).max(300),
  phone: z.string().trim().max(40).refine((value) => /^(?:56)?9\d{8}$/.test(value.replace(/\D/g, '')), 'Celular inválido'),
  email: z.email(),
  role: z.enum(['vecino', 'dirigente']).default('vecino'),
  boardPosition: assignableBoardPositionSchema.optional(),
}).refine((data) => data.role === 'vecino' || Boolean(data.boardPosition), {
  message: 'El cargo es obligatorio para dirigentes.',
  path: ['boardPosition'],
});

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'No autorizado' }, { status: 401 });

  const limit = await rateLimit(`member-invite:${user.id}`, 10, 60 * 60_000);
  if (!limit.allowed) {
    return NextResponse.json({ error: 'Límite de invitaciones alcanzado. Intenta más tarde.' }, { status: 429 });
  }

  const parsed = memberSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Revisa los datos del socio.', details: z.flattenError(parsed.error) }, { status: 400 });
  }

  const capability = parsed.data.role === 'dirigente' ? 'mandates.manage' : 'roster.write';
  const scope = await resolveJuntaAccess(supabase, capability, parsed.data.juntaId);
  if (!scope) return NextResponse.json({ error: 'Tu mandato no autoriza esta invitación.' }, { status: 403 });

  try {
    const admin = createAdminClient(user.id);
    const { data: junta } = await admin.from('juntas').select('invite_code,name').eq('id',scope).maybeSingle();
    if (!junta?.invite_code) return NextResponse.json({ error: 'La junta no admite invitaciones.' }, { status: 409 });
    const { error: authorizationError } = await supabase.rpc('authorize_member_invitation', { p_junta: scope, p_email: parsed.data.email.toLowerCase(), p_rut: cleanRUT(parsed.data.rut) });
    if (authorizationError) return NextResponse.json({ error: authorizationError.message }, { status: 400 });
    const { data, error } = await admin.auth.admin.generateLink({
      type: 'invite',
      email: parsed.data.email,
      options: {
        data: {
          name: parsed.data.name,
          rut: cleanRUT(parsed.data.rut),
          address: parsed.data.address,
          phone: parsed.data.phone,
          junta_action: 'join',
          invite_code: junta.invite_code,
        },
        redirectTo: `${publicAppUrl()}/aceptar-invitacion`,
      },
    });

    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    try {
      const inviteEmail = membershipInviteTemplate({
        name: parsed.data.name,
        juntaName: junta.name,
        actionUrl: authActionUrl(data.properties),
      });
      const delivery = await sendTransactionalEmail({
        to: parsed.data.email,
        ...inviteEmail,
        idempotencyKey: `manual-member-invite:${data.user.id}`,
      });
      if (!delivery.delivered) throw new Error('Resend no está configurado.');
    } catch (error) {
      await admin.auth.admin.deleteUser(data.user.id);
      throw error;
    }
    if (parsed.data.role === 'dirigente') {
      const { error: roleError } = await supabase.rpc('change_junta_mandate', {
        p_junta: scope, p_account: data.user.id, p_position: parsed.data.boardPosition,
      });
      if (roleError) return NextResponse.json({ error: 'Se envió la invitación. El cargo debe asignarse desde Cargos y permisos.' }, { status: 409 });
    }
    return NextResponse.json({ id: data.user.id }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'No fue posible enviar la invitación.';
    return NextResponse.json({ error: message }, { status: 503 });
  }
}
