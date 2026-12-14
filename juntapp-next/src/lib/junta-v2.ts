import 'server-only';
import { cache } from 'react';
import { notFound, redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';

export type Mandate = { junta_id: string; name: string; slug: string; position: string; capabilities: string[] };
export const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const positions = { presidente: 'Presidencia', secretario: 'Secretaría', tesorero: 'Tesorería', dirigente: 'Directiva' };

export const loadMandates = cache(async (): Promise<Mandate[]> => {
  const client = await createClient();
  const { data: { user } } = await client.auth.getUser();
  if (!user) redirect('/login?destino=gestion');
  const { data, error } = await client.rpc('my_junta_mandates');
  if (error) throw new Error('No pudimos verificar los permisos de la directiva.');
  return (data ?? []) as Mandate[];
});

export async function requireMandate(junta: string, capability?: string) {
  if (!uuidPattern.test(junta)) notFound();
  const mandate = (await loadMandates()).find((entry) => entry.junta_id === junta);
  if (!mandate || (capability && !mandate.capabilities.includes(capability))) notFound();
  return mandate;
}

export function safeDirectoryError(error: { code?: string; message?: string }) {
  if (error.code === '42501') return 'Tu cargo ya no tiene permiso para esta acción.';
  if (error.code === '23505') return 'Ya existe un registro con esos datos. Revisa el RUT, el número de inscripción o la dirección.';
  if (error.code === 'P0002') return 'El registro ya no está disponible en esta junta.';
  if (error.code === '22023' || error.code === 'P0001') return error.message ?? 'Revisa los datos ingresados.';
  return 'No pudimos guardar los cambios. Revisa los campos obligatorios y vuelve a intentar.';
}

export function qrDemoEnabled() {
  if (process.env.JUNTAPP_QR_DEMO !== '1') return false;
  try { return ['localhost','127.0.0.1','[::1]'].includes(new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).hostname); }
  catch { return false; }
}


export function qrDemoSameOrigin(request: Request) {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (!origin || !host) return false;
  try {
    const candidate = new URL(origin);
    return candidate.host === host && ['http:', 'https:'].includes(candidate.protocol) &&
      ['localhost','127.0.0.1','[::1]'].includes(candidate.hostname);
  } catch { return false; }
}
