import 'server-only';
import { randomUUID } from 'node:crypto';
import { createAdminClient } from '@/lib/supabase/admin';

type OAuthTokenResponse = {
  access_token: string;
  refresh_token?: string;
  public_key?: string;
  expires_in?: number;
  user_id: number;
  message?: string;
};

export type JuntaMercadoPagoAccount = {
  junta_id: string;
  mercadopago_user_id: number;
  access_token: string;
  refresh_token: string | null;
  public_key: string | null;
  expires_at: string | null;
};

function oauthConfig() {
  const clientId = process.env.MERCADOPAGO_CLIENT_ID;
  const clientSecret = process.env.MERCADOPAGO_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error('La conexión OAuth de Mercado Pago todavía no está configurada.');
  }
  return { clientId, clientSecret };
}

function credentialsEncryptionKey() {
  const key = process.env.MERCADOPAGO_CREDENTIALS_ENCRYPTION_KEY;
  if (!key || key.length < 32) throw new Error('Falta configurar el cifrado de credenciales de Mercado Pago.');
  return key;
}

export function mercadoPagoConnectConfigured() {
  try { oauthConfig(); return true; } catch { return false; }
}

export function mercadoPagoOAuthRedirectUri(origin?: string) {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '') ?? origin?.replace(/\/$/, '');
  if (!appUrl) throw new Error('Falta configurar NEXT_PUBLIC_APP_URL.');
  // This exact URL is registered in the Mercado Pago application console.
  return `${appUrl}/api/mercadopago/callback`;
}

export function mercadoPagoOAuthPkceEnabled() {
  return process.env.MERCADOPAGO_OAUTH_PKCE_ENABLED !== 'false';
}

export function buildMercadoPagoAuthorizationUrl({ state, codeChallenge, origin }: { state: string; codeChallenge?: string; origin?: string }) {
  const { clientId } = oauthConfig();
  const url = new URL('https://auth.mercadopago.com/authorization');
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', mercadoPagoOAuthRedirectUri(origin));
  url.searchParams.set('state', state);
  if (codeChallenge) {
    url.searchParams.set('code_challenge', codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
  }
  return url;
}

async function requestOAuthToken(body: Record<string, unknown>) {
  const response = await fetch('https://api.mercadopago.com/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  });
  const raw = await response.text();
  const result = (raw ? JSON.parse(raw) : {}) as OAuthTokenResponse;
  if (!response.ok || !result.access_token || !result.user_id) {
    throw new Error(result.message ?? `Mercado Pago rechazó la autorización (HTTP ${response.status}).`);
  }
  return result;
}

async function storeAccount(juntaId: string, token: OAuthTokenResponse, actorId: string) {
  const encryptionKey = credentialsEncryptionKey();
  const expiresAt = token.expires_in
    ? new Date(Date.now() + token.expires_in * 1000).toISOString()
    : null;
  const params = {
    p_junta_id: juntaId,
    p_mercadopago_user_id: token.user_id,
    p_access_token: token.access_token,
    p_refresh_token: token.refresh_token ?? null,
    p_public_key: token.public_key ?? null,
    p_expires_at: expiresAt,
    p_encryption_key: encryptionKey,
  };
  const { error } = await createAdminClient(actorId).rpc('connect_mercadopago_junta_account', { ...params, p_actor_id: actorId });
  if (error) throw new Error(error.message);
}

export async function exchangeMercadoPagoAuthorization({ juntaId, actorId, code, codeVerifier, origin }: { juntaId: string; actorId: string; code: string; codeVerifier?: string; origin?: string }) {
  const { clientId, clientSecret } = oauthConfig();
  const token = await requestOAuthToken({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: 'authorization_code',
    code,
    redirect_uri: mercadoPagoOAuthRedirectUri(origin),
    ...(codeVerifier ? { code_verifier: codeVerifier } : {}),
    ...(process.env.MERCADOPAGO_OAUTH_TEST_MODE === 'true' ? { test_token: true } : {}),
  });
  await storeAccount(juntaId, token, actorId);
  return token;
}

export async function getJuntaMercadoPagoAccount(juntaId: string) {
  const encryptionKey = credentialsEncryptionKey();
  const admin = createAdminClient();
  const accountParams = {
    p_junta_id: juntaId,
    p_encryption_key: encryptionKey,
  };
  async function readAccount() {
    const { data, error } = await admin.rpc('get_mercadopago_junta_account', accountParams);
    if (error) {
      console.error('[Mercado Pago] Error al leer la conexión.', { juntaId, code: error.code });
      throw new Error('No fue posible leer la conexión de Mercado Pago.');
    }
    return (data?.[0] as JuntaMercadoPagoAccount | undefined) ?? null;
  }

  const account = await readAccount();
  if (!account) return null;

  const expiresSoon = account.expires_at && new Date(account.expires_at).getTime() <= Date.now() + 5 * 60_000;
  if (!expiresSoon) return account;
  if (!account.refresh_token) throw new Error('La autorización de Mercado Pago expiró. Conecta la cuenta nuevamente.');

  const leaseId = randomUUID();
  const { data: claimed, error: claimError } = await admin.rpc('claim_mercadopago_refresh', {
    ...accountParams, p_lease_id: leaseId,
  });
  if (claimError) throw new Error('No fue posible reservar la renovación de Mercado Pago.', { cause: claimError });
  const leased = claimed?.[0] as JuntaMercadoPagoAccount | undefined;
  if (!leased) {
    // Someone else holds the lease, or the connection changed after the read.
    for (const delay of [0, 250, 500, 1000]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      const current = await readAccount();
      if (!current || !current.expires_at || Date.parse(current.expires_at) > Date.now() + 30_000) return current;
    }
    throw new Error('La conexión de Mercado Pago se está renovando. Intenta nuevamente.');
  }

  const { clientId, clientSecret } = oauthConfig();
  const refreshed = await requestOAuthToken({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: 'refresh_token',
    refresh_token: leased.refresh_token,
  });
  if (String(refreshed.user_id) !== String(leased.mercadopago_user_id)) {
    throw new Error('La renovación de Mercado Pago devolvió una cuenta distinta.');
  }
  const { data: completed, error: completeError } = await admin.rpc('complete_mercadopago_refresh', {
    ...accountParams,
    p_lease_id: leaseId,
    p_mercadopago_user_id: refreshed.user_id,
    p_access_token: refreshed.access_token,
    p_refresh_token: refreshed.refresh_token ?? null,
    p_public_key: refreshed.public_key ?? null,
    p_expires_at: refreshed.expires_in ? new Date(Date.now() + refreshed.expires_in * 1000).toISOString() : null,
  });
  if (completeError) throw new Error('No fue posible guardar la renovación de Mercado Pago.', { cause: completeError });

  const current = await readAccount();
  if (!completed && current?.expires_at && Date.parse(current.expires_at) <= Date.now()) {
    throw new Error('La conexión de Mercado Pago cambió durante la renovación. Intenta nuevamente.');
  }
  return current;
}
