import 'server-only';
import type { createClient } from '@/lib/supabase/server';

type Client = Awaited<ReturnType<typeof createClient>>;
export type LedgerFilters = ReturnType<typeof ledgerFilters>;

export function ledgerFilters(input: Record<string, string | undefined>) {
  const date = (value?: string) => /^20\d\d-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/.test(value ?? '') ? value! : '';
  return {
    from: date(input.desde), to: date(input.hasta),
    type: input.tipo === 'ingreso' || input.tipo === 'egreso' ? input.tipo : '',
    search: (input.buscar ?? '').trim().slice(0, 100),
    page: Math.min(1000, Math.max(1, Number.parseInt(input.page ?? '1', 10) || 1)),
  };
}

export function ledgerSearch(client: Client, junta: string, filters: LedgerFilters, offset: number, limit: number) {
  let query = client.from('transactions')
    .select('id,date,type,description,category,source,account_code,gross_amount,net_amount,verification_status', { count: 'exact' })
    .eq('junta_id', junta).order('date', { ascending: false }).order('id', { ascending: false }).range(offset, offset + limit - 1);
  if (filters.from) query = query.gte('date', filters.from);
  if (filters.to) query = query.lte('date', filters.to);
  if (filters.type) query = query.eq('type', filters.type);
  if (filters.search) query = query.ilike('description', '%' + filters.search.replace(/[\\%_*]/g, '') + '%');
  return query;
}

export function ledgerParams(filters: LedgerFilters, page?: number) {
  const params = new URLSearchParams({ s: 'cuotas', vista: 'caja' });
  if (filters.from) params.set('desde', filters.from);
  if (filters.to) params.set('hasta', filters.to);
  if (filters.type) params.set('tipo', filters.type);
  if (filters.search) params.set('buscar', filters.search);
  if (page && page > 1) params.set('page', String(page));
  return params;
}
