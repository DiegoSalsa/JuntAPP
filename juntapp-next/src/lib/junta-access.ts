import 'server-only';
import type { createClient } from '@/lib/supabase/server';

type UserClient = Awaited<ReturnType<typeof createClient>>;
type Access = { junta_id: string; capabilities: string[] };

export async function hasJuntaCapability(client: UserClient, junta: string, capability: string) {
  const { data } = await client.rpc('junta_can', { p_junta: junta, p_capability: capability });
  return data === true;
}

/** Older links may omit the junta only when the user administers a single organization. */
export async function resolveJuntaAccess(client: UserClient, capability: string, explicit?: string) {
  if (explicit) return await hasJuntaCapability(client, explicit, capability) ? explicit : null;
  const { data, error } = await client.rpc('my_junta_mandates');
  if (error) return null;
  const mandates = (data ?? []) as Access[];
  return mandates.length === 1 && mandates[0].capabilities.includes(capability) ? mandates[0].junta_id : null;
}
