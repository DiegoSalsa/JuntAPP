import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { syncMercadoPagoTreasury } from '@/lib/mercadopago-treasury';
import { reconcileGuestQueue } from '@/lib/guest-mp';
import { z } from 'zod';

const healthShape = z.object({
  financialExceptions: z.number().int().nonnegative(),
  retrying: z.number().int().nonnegative(),
  ready: z.number().int().nonnegative(),
  overdue: z.number().int().nonnegative(),
});

async function guestReport() {
  const run = await reconcileGuestQueue().catch(() => null);
  const snapshot = await Promise.resolve()
    .then(() => createAdminClient().rpc('guest_reconciliation_health'))
    .catch(() => null);
  const health = healthShape.safeParse(snapshot?.data).data ?? null;

  if (!run || snapshot?.error || !health) {
    const error = run ? 'guest_health_unavailable' : 'guest_queue_unavailable';
    return { status: 'failed', error, run, health } as const;
  }
  if (run.issues || run.leaseLost || health.financialExceptions || health.retrying || health.overdue) {
    return { status: 'degraded', run, health } as const;
  }
  return { status: run.enabled ? 'completed' : 'disabled', run, health } as const;
}

export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'No autorizado.' }, { status: 401 });
  }

  const guestOnly = new URL(request.url).searchParams.get('scope') === 'guest';
  const pendingGuest = guestReport();
  const results = { imported: 0, requested: 0, pending: 0, failedReports: 0, errors: [] as string[] };

  if (!guestOnly) {
    const accounts = await Promise.resolve()
      .then(() => createAdminClient().from('mercadopago_junta_accounts').select('junta_id'))
      .catch(() => null);
    if (!accounts || accounts.error) results.errors.push('merchant_accounts_unavailable');
    for (const account of accounts?.data ?? []) {
      try {
        const synced = await syncMercadoPagoTreasury(account.junta_id);
        results.imported += synced.imported;
        results.pending += synced.pending;
        results.failedReports += synced.failedReports;
        if (synced.requested) results.requested++;
      } catch {
        results.errors.push('legacy_account_sync_failed');
      }
    }
  }

  const guest = await pendingGuest;
  let status: 'completed' | 'disabled' | 'degraded' | 'failed' = 'completed';
  if (guest.status === 'failed' || results.errors.includes('merchant_accounts_unavailable')) {
    status = 'failed';
  } else if (guest.status === 'degraded' || results.errors.length || results.failedReports) {
    status = 'degraded';
  } else if (guestOnly && guest.status === 'disabled') {
    status = 'disabled';
  }

  if (status === 'failed' || status === 'degraded') {
    console.warn('[treasury-reconciliation]', {
      scope: guestOnly ? 'guest' : 'all', status, legacyErrors: results.errors.length,
      failedReports: results.failedReports, guest,
    });
  }
  return NextResponse.json({ ok: status === 'completed', status, ...(guestOnly ? {} : results), guest }, {
    status: status === 'completed' ? 200 : status === 'disabled' ? 409 : 503,
    headers: { 'cache-control': 'private, no-store' },
  });
}
