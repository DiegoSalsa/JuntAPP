import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};
import { createClient } from '@/lib/supabase/server';
import OriginalDashboardShell from '@/components/original/OriginalDashboardShell';
import { juntaHasActiveAccess } from '@/lib/junta-billing';
import { expireJuntaTrialIfNeeded } from '@/lib/junta-trial';

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError) {
    if (authError.name === 'AuthSessionMissingError' || authError.status === 401 || authError.status === 403 || authError.code === 'refresh_token_not_found') redirect('/login');
    console.error('[dashboard] Authentication unavailable', { route: 'dashboard', code: authError.code });
    throw new Error('No fue posible verificar la sesión.');
  }
  if (!user) redirect('/login');

  const [{ data: profile, error: profileError }, { data: mandates, error: mandateError }] = await Promise.all([
    supabase.from('profiles').select('*, juntas(*)').eq('id', user.id).maybeSingle(),
    supabase.rpc('my_junta_mandates'),
  ]);
  if (profileError) {
    console.error('[dashboard] Profile unavailable', { route: 'dashboard', code: profileError.code });
    throw new Error('No fue posible cargar el perfil.');
  }
  if (mandateError) throw new Error('No fue posible verificar tu cargo.');
  if (!profile) redirect(Array.isArray(mandates)&&mandates.length?'/gestion':'/login');
  const mandate = (mandates ?? []).find((row: { junta_id: string }) => row.junta_id === profile.junta_id);
  const effectiveProfile = { ...profile, role: mandate ? 'dirigente' : 'vecino', board_position: mandate?.position ?? null };
  const rawJunta = Array.isArray(profile.juntas) ? profile.juntas[0] : profile.juntas;
  if (!rawJunta) redirect('/registro/pago');
  const junta = await expireJuntaTrialIfNeeded(rawJunta);
  if (!juntaHasActiveAccess(junta)) redirect('/registro/pago');
  const trialEndsAt = junta.billing_mode === 'trial_then_subscription' ? junta.trial_ends_at : null;

  return (
    <>
      <OriginalDashboardShell profile={effectiveProfile} junta={junta} trialEndsAt={trialEndsAt}>{children}</OriginalDashboardShell>
    </>
  );
}
