import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { csvCell } from '@/lib/directory-csv';
import { uuidPattern } from '@/lib/junta-v2';
import { hasJuntaCapability } from '@/lib/junta-access';
import { ledgerFilters, ledgerSearch } from '@/lib/junta-ledger';

export async function GET(request: NextRequest) {
  const search = request.nextUrl.searchParams;
  const junta = search.get('junta') ?? '';
  if (!uuidPattern.test(junta)) return NextResponse.json({ error: 'Junta no encontrada.' }, { status: 404 });
  const client = await createClient();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sesión requerida.' }, { status: 401 });
  if (!(await hasJuntaCapability(client, junta, 'finance.export'))) {
    return NextResponse.json({ error: 'Tu cargo no permite exportar la caja.' }, { status: 403 });
  }
  const filters = ledgerFilters(Object.fromEntries(search));
  const rows = ['Fecha;Concepto;Tipo;Categoría;Cuenta;Origen;Monto bruto;Monto neto;Acreditación'];
  const pageSize = 200;
  for (let offset = 0; offset < 5000; offset += pageSize) {
    const page = await ledgerSearch(client, junta, filters, offset, pageSize);
    if (page.error || !(await hasJuntaCapability(client, junta, 'finance.export'))) {
      return NextResponse.json({ error: 'No pudimos completar la descarga.' }, { status: 403 });
    }
    if ((page.count ?? 0) > 5000) return NextResponse.json({ error: 'Acota el período a 5.000 movimientos.' }, { status: 422 });
    for (const row of page.data ?? []) rows.push([
      row.date, row.description, row.type, row.category, row.account_code, row.source,
      row.gross_amount, row.net_amount, row.verification_status,
    ].map(csvCell).join(';'));
    if ((page.data?.length ?? 0) < pageSize) break;
  }
  return new NextResponse('\uFEFF' + rows.join('\r\n'), {
    headers: {
      'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="caja-juntapp.csv"',
      'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
    },
  });
}
