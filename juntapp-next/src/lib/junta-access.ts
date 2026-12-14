import 'server-only';
import type { createClient } from '@/lib/supabase/server';

type UserClient = Awaited<ReturnType<typeof createClient>>;
type Access = { junta_id: string; capabilities: string[] };

export async function hasJuntaCapability(client: UserClient, junta: string, capability: string) {
  const { data } = await client.rpc('junta_can', { p_junta: junta, p_capability: capability });
  return data === true;
}

/** Old callers use their profile's preferred junta. Account-only callers must have an unambiguous match. */
export async function resolveJuntaAccess(client: UserClient, userId: string, capability: string, explicit?: string) {
  const { data, error } = await client.rpc('my_junta_mandates');
  if (error) return null;
  const allowed = ((data ?? []) as Access[]).filter((row) => row.capabilities.includes(capability));
  if (explicit) return allowed.find((row) => row.junta_id === explicit)?.junta_id ?? null;
  const { data: profile } = await client.from('profiles').select('junta_id').eq('id', userId).maybeSingle();
  if (profile) return allowed.find((row) => row.junta_id === profile.junta_id)?.junta_id ?? null;
  return allowed.length === 1 ? allowed[0].junta_id : null;
}
