import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { syncMercadoPagoTreasury } from '@/lib/mercadopago-treasury';
import { reconcileGuestQueue } from '@/lib/guest-mp';

export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'No autorizado.' }, { status: 401 });
  }

  const guest = reconcileGuestQueue().catch(() => null);
  if (new URL(request.url).searchParams.get('scope') === 'guest') {
    const summary = await guest;
    return NextResponse.json({ ok: !!summary && summary.leaseLost === 0, guest: summary }, { status: summary ? 200 : 503 });
  }

  const { data: accounts, error } = await createAdminClient()
    .from('mercadopago_junta_accounts')
    .select('junta_id');
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const results = { imported: 0, requested: 0, pending: 0, errors: [] as string[] };
  for (const account of accounts ?? []) {
    try {
      const synced = await syncMercadoPagoTreasury(account.junta_id);
      results.imported += synced.imported;
      results.pending += synced.pending;
      if (synced.requested) results.requested += 1;
    } catch (syncError) {
      results.errors.push(`${account.junta_id}: ${syncError instanceof Error ? syncError.message : 'error desconocido'}`);
    }
  }
  const summary=await guest;
  return NextResponse.json({ ok: results.errors.length === 0 && !!summary && summary.leaseLost === 0, ...results, guest:summary });
}
