import 'server-only';

import { getSuperadminAccount } from '@/lib/superadmin-config';
import { sendTransactionalEmail } from '@/lib/email';
import { superadminLoginCodeTemplate } from '@/lib/email-templates';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  createSixDigitSuperadminCode,
  createSuperadminChallenge,
  hashSuperadminLoginCode,
  SUPERADMIN_CODE_TTL_SECONDS,
  type SuperadminChallenge,
} from '@/lib/superadmin-session';

export async function requestSuperadminLoginCode(email: string) {
  const account = getSuperadminAccount(email);
  if (!account) return { status: 'not_authorized' as const };

  const code = createSixDigitSuperadminCode();
  const { challenge, token: challengeToken } = createSuperadminChallenge(account.email);
  const admin = createAdminClient();
  const { data: issued, error: issueError } = await admin.rpc('issue_superadmin_challenge', {
    p_email: challenge.email,
    p_nonce: challenge.nonce,
    p_code_hash: hashSuperadminLoginCode(challenge, code),
  });
  if (issueError) {
    console.error('[Superadmin] No fue posible guardar el desafío.', { code: issueError.code });
    return { status: 'storage_error' as const };
  }
  if (!issued) return { status: 'cooldown' as const };
  const template = superadminLoginCodeTemplate({
    name: account.name,
    code,
    expiresInMinutes: SUPERADMIN_CODE_TTL_SECONDS / 60,
  });

  try {
    const result = await sendTransactionalEmail({
      to: account.email,
      ...template,
      idempotencyKey: `superadmin-login:${challenge.nonce}`,
    });
    if (!result.delivered) {
      console.error('[Superadmin] El servicio de correo no está configurado.');
      await discardUndeliveredChallenge(challenge);
      return { status: 'not_configured' as const };
    }

    console.info('[Superadmin] Código de acceso enviado.', { emailProviderIds: result.ids });
    return { status: 'sent' as const, challengeToken };
  } catch (error) {
    console.error('[Superadmin] No fue posible enviar el código de acceso.', error);
    await discardUndeliveredChallenge(challenge);
    return { status: 'provider_error' as const };
  }
}

async function discardUndeliveredChallenge(challenge: SuperadminChallenge) {
  const { error } = await createAdminClient().from('superadmin_login_challenges').delete()
    .eq('email', challenge.email).eq('nonce', challenge.nonce);
  if (error) console.error('[Superadmin] No fue posible descartar el desafío.', { code: error.code });
}

export async function consumeSuperadminLoginCode(challenge: SuperadminChallenge, code: string, sessionId: string) {
  const { data, error } = await createAdminClient().rpc('redeem_superadmin_challenge', {
    p_email: challenge.email,
    p_nonce: challenge.nonce,
    p_code_hash: hashSuperadminLoginCode(challenge, code),
    p_session_id: sessionId,
  });
  if (error) console.error('[Superadmin] No fue posible verificar el desafío.', { code: error.code });
  return !error && data === true;
}
