import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import ComunicacionesClient from '@/components/dashboard/comunicaciones/ComunicacionesClient';
import { createClient } from '@/lib/supabase/server';

export const metadata: Metadata = {
  title: 'Comunicaciones — JuntAPP',
};

export default async function ComunicacionesPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) redirect('/login');

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .single();

  if (profileError) throw new Error('No fue posible cargar tu perfil.', { cause: profileError });
  if (!profile) redirect('/login');

  const { data: announcements, error: announcementsError } = await supabase
    .from('announcements')
    .select('*')
    .eq('junta_id', profile.junta_id)
    .order('date', { ascending: false })
    .order('created_at', { ascending: false });
  if (announcementsError) throw new Error('No fue posible cargar las comunicaciones.', { cause: announcementsError });

  return <ComunicacionesClient announcements={announcements ?? []} currentProfile={profile} />;
}
