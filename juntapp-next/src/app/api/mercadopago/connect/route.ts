import { createHash, randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { resolveJuntaAccess } from '@/lib/junta-access';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { buildMercadoPagoAuthorizationUrl, mercadoPagoOAuthPkceEnabled } from '@/lib/mercadopago-connect';

function base64Url(buffer: Buffer) {
  return buffer.toString('base64url');
}

export async function GET(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Debes iniciar sesión.' }, { status: 401 });

  const requested = new URL(request.url).searchParams.get('junta');
  if (requested && !z.uuid().safeParse(requested).success) return NextResponse.json({ error: 'Junta inválida.' }, { status: 400 });
  const junta = await resolveJuntaAccess(supabase, user.id, 'finance.connect', requested ?? undefined);
  if (!junta) {
    return NextResponse.json({ error: 'Solo la presidencia puede conectar la cuenta de Mercado Pago.' }, { status: 403 });
  }

  try {
    const state = base64Url(randomBytes(32));
    const usePkce = mercadoPagoOAuthPkceEnabled();
    const verifier = usePkce ? base64Url(randomBytes(64)) : undefined;
    const challenge = verifier ? createHash('sha256').update(verifier).digest('base64url') : undefined;
    const authorizationUrl = buildMercadoPagoAuthorizationUrl({
      state,
      codeChallenge: challenge,
      origin: new URL(request.url).origin,
    });
    const response = NextResponse.redirect(authorizationUrl);
    const secure = authorizationUrl.protocol === 'https:' && process.env.NODE_ENV === 'production';
    const options = { httpOnly: true, secure, sameSite: 'lax' as const, maxAge: 600, path: '/' };
    response.cookies.set('mp_oauth_state', state, options);
    if (verifier) response.cookies.set('mp_oauth_verifier', verifier, options);
    response.cookies.set('mp_oauth_junta', junta, options);
    return response;
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'No fue posible iniciar la conexión.' }, { status: 503 });
  }
}
