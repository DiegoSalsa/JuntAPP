import 'server-only';
import { createClient } from '@supabase/supabase-js';

export function createAdminClient(auditActor?: string) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceRoleKey) {
    throw new Error('Falta configurar SUPABASE_SERVICE_ROLE_KEY.');
  }

  return createClient(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    ...(auditActor ? { global: { headers: { 'x-juntapp-audit-actor': auditActor } } } : {}),
  });
}
