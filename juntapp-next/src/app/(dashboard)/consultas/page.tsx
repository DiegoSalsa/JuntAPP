import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import VotacionesClient from '@/components/dashboard/votaciones/VotacionesClient';
import { createClient } from '@/lib/supabase/server';

export const metadata: Metadata = {
  title: 'Consultas — JuntAPP',
};

export default async function ConsultasPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/login');

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .single();
  if (profileError || !profile) throw new Error('No fue posible cargar tu perfil.', { cause: profileError });

  const [{ data: polls, error: pollsError }, { data: proposals, error: proposalsError },
    { data: pollOverview, error: pollOverviewError }] = await Promise.all([
    supabase.from('polls').select('*').eq('junta_id', profile.junta_id).order('created_at', { ascending: false }),
    supabase.from('poll_proposals').select('*').eq('junta_id', profile.junta_id).order('created_at', { ascending: false }),
    supabase.rpc('poll_overview'),
  ]);
  const readError = pollsError ?? proposalsError ?? pollOverviewError;
  if (readError) throw new Error('No fue posible cargar las consultas.', { cause: readError });
  const overviewByPoll = new Map<string, { counts: Map<string, number>; hasVoted: boolean }>();
  for (const row of pollOverview ?? []) {
    const current = overviewByPoll.get(row.poll_id) ?? { counts: new Map<string, number>(), hasVoted: false };
    current.counts.set(row.option_id, Number(row.votes ?? 0));
    current.hasVoted = current.hasVoted || Boolean(row.has_voted);
    overviewByPoll.set(row.poll_id, current);
  }
  const enrichedPolls = (polls || []).map((poll) => {
    const overview = overviewByPoll.get(poll.id) ?? { counts: new Map<string, number>(), hasVoted: false };
    const options = (poll.options as { id: string; text: string }[]).map((option) => ({ ...option, votes: overview.counts.get(option.id) ?? 0 }));
    return { ...poll, options, hasVoted: overview.hasVoted };
  });

  return <VotacionesClient polls={enrichedPolls} currentProfile={profile} proposals={proposals ?? []} />;
}
