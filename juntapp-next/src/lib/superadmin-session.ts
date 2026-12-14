import 'server-only';

import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { getSuperadminAccount } from '@/lib/superadmin-config';
import { createAdminClient } from '@/lib/supabase/admin';

export const SUPERADMIN_SESSION_COOKIE = 'juntapp_superadmin_session';
export const SUPERADMIN_CHALLENGE_COOKIE = 'juntapp_superadmin_challenge';
export const SUPERADMIN_CODE_TTL_SECONDS = 10 * 60;
export const SUPERADMIN_SESSION_TTL_SECONDS = 8 * 60 * 60;
export const SUPERADMIN_CODE_RESEND_SECONDS = 60;

export type SuperadminSession = {
  id: string;
  email: string;
  name: string;
  sessionId: string;
};

type SessionPayload = SuperadminSession & {
  kind: 'session';
  version: 2;
  expiresAt: number;
};

export type SuperadminChallenge = {
  kind: 'challenge';
  version: 2;
  nonce: string;
  email: string;
  issuedAt: number;
  expiresAt: number;
};

function authSecret(purpose: 'session' | 'code') {
  const configured = purpose === 'code' ? process.env.SUPERADMIN_CODE_SECRET : process.env.SUPERADMIN_SESSION_SECRET;
  if (configured && configured.length >= 32) return configured;
  throw new Error(`Falta SUPERADMIN_${purpose === 'code' ? 'CODE' : 'SESSION'}_SECRET con al menos 32 caracteres.`);
}

function sign(encodedPayload: string, purpose: 'session' | 'code') {
  return createHmac('sha256', authSecret(purpose))
    .update(`${purpose}:${encodedPayload}`)
    .digest('base64url');
}

function encodeToken(payload: object, purpose: 'session' | 'code') {
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${encodedPayload}.${sign(encodedPayload, purpose)}`;
}

function decodeToken(token: string, purpose: 'session' | 'code'): unknown {
  const [encodedPayload, providedSignature, extra] = token.split('.');
  if (!encodedPayload || !providedSignature || extra) return null;

  const expectedSignature = sign(encodedPayload, purpose);
  const provided = Buffer.from(providedSignature);
  const expected = Buffer.from(expectedSignature);
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null;

  try {
    return JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

export function hashSuperadminLoginCode(challenge: SuperadminChallenge, code: string) {
  return createHmac('sha256', authSecret('code'))
    .update(`superadmin-code:${challenge.email}:${challenge.nonce}:${code}`)
    .digest('hex');
}

export function createSixDigitSuperadminCode() {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export function createSuperadminChallenge(email: string) {
  const now = Math.floor(Date.now() / 1000);
  const payload: SuperadminChallenge = {
    kind: 'challenge',
    version: 2,
    nonce: randomUUID(),
    email,
    issuedAt: now,
    expiresAt: now + SUPERADMIN_CODE_TTL_SECONDS,
  };
  return { challenge: payload, token: encodeToken(payload, 'code') };
}

export function verifySuperadminChallenge(token: string | undefined): SuperadminChallenge | null {
  if (!token) return null;
  const payload = decodeToken(token, 'code') as Partial<SuperadminChallenge> | null;
  if (
    !payload ||
    payload.kind !== 'challenge' ||
    payload.version !== 2 ||
    typeof payload.nonce !== 'string' ||
    typeof payload.email !== 'string' ||
    typeof payload.issuedAt !== 'number' ||
    typeof payload.expiresAt !== 'number' ||
    payload.expiresAt <= Math.floor(Date.now() / 1000) ||
    !getSuperadminAccount(payload.email)
  ) {
    return null;
  }
  return payload as SuperadminChallenge;
}

export function createSuperadminSessionToken(email: string) {
  const account = getSuperadminAccount(email);
  if (!account) return null;
  const payload: SessionPayload = {
    kind: 'session',
    version: 2,
    id: `superadmin:${account.email}`,
    email: account.email,
    name: account.name,
    sessionId: randomUUID(),
    expiresAt: Math.floor(Date.now() / 1000) + SUPERADMIN_SESSION_TTL_SECONDS,
  };
  return { token: encodeToken(payload, 'session'), sessionId: payload.sessionId };
}

export function verifySuperadminSessionToken(token: string | undefined): SuperadminSession | null {
  if (!token) return null;
  const payload = decodeToken(token, 'session') as Partial<SessionPayload> | null;
  if (
    !payload ||
    payload.kind !== 'session' ||
    payload.version !== 2 ||
    typeof payload.id !== 'string' ||
    typeof payload.email !== 'string' ||
    typeof payload.name !== 'string' ||
    typeof payload.sessionId !== 'string' ||
    typeof payload.expiresAt !== 'number' ||
    payload.expiresAt <= Math.floor(Date.now() / 1000) ||
    !getSuperadminAccount(payload.email)
  ) {
    return null;
  }
  return { id: payload.id, email: payload.email, name: payload.name, sessionId: payload.sessionId };
}

export async function getSuperadminSession() {
  const cookieStore = await cookies();
  const session = verifySuperadminSessionToken(cookieStore.get(SUPERADMIN_SESSION_COOKIE)?.value);
  if (!session) return null;
  const { data, error } = await createAdminClient().from('superadmin_sessions').select('id')
    .eq('id', session.sessionId).eq('email', session.email).is('revoked_at', null)
    .gt('expires_at', new Date().toISOString()).maybeSingle();
  if (error) throw new Error('No fue posible verificar la sesión de Superadmin.', { cause: error });
  return data ? session : null;
}

export async function revokeSuperadminSession(token: string | undefined) {
  const session = verifySuperadminSessionToken(token);
  if (!session) return;
  const { error } = await createAdminClient().from('superadmin_sessions')
    .update({ revoked_at: new Date().toISOString() }).eq('id', session.sessionId)
    .eq('email', session.email).is('revoked_at', null);
  if (error) throw new Error('No fue posible revocar la sesión de Superadmin.', { cause: error });
}

export function superadminCookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge,
  };
}
