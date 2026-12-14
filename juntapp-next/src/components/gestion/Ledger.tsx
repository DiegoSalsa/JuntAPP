import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { currency } from '@/lib/pilot-treasury';
import { ledgerSearch, ledgerParams, type LedgerFilters } from '@/lib/junta-ledger';
import ActionForm from './ActionForm';

type Action = React.ComponentProps<typeof ActionForm>['action'];
const pageSize = 25;
const accounts: Record<string, string> = { cash: 'Efectivo', bank: 'Banco', mercadopago: 'Mercado Pago' };

export default async function Ledger({ junta, filters, action, canExport }: {
  junta: string; filters: LedgerFilters; action?: Action; canExport: boolean;
}) {
  const client = await createClient();
  const [entries, totals] = await Promise.all([
    ledgerSearch(client, junta, filters, (filters.page - 1) * pageSize, pageSize),
    client.rpc('treasury_summary', {
      p_junta_id: junta, p_from_date: filters.from || null, p_to_date: filters.to || null, p_type: null, p_source: null,
    }),
  ]);
  if (entries.error) return <p className="g-alert" role="alert">No pudimos cargar la caja. Revisa los filtros.</p>;
  const params = ledgerParams(filters);
  params.set('junta', junta);
  const summary = totals.error ? null : totals.data?.[0];
  const pages = Math.max(1, Math.ceil((entries.count ?? 0) / pageSize));
  const url = (page: number) => '/gestion/' + junta + '?' + ledgerParams(filters, page);
  return <>
    {summary && <section className="g-surface g-record">
      <h2>Resumen de caja</h2>
      <dl className="pilot-finance">
        <div><dt>Ingresos</dt><dd>{currency.format(Number(summary.income))}</dd></div>
        <div><dt>Egresos y comisiones</dt><dd>{currency.format(Number(summary.expenses))}</dd></div>
        <div><dt>Saldo del período</dt><dd>{currency.format(Number(summary.balance))}</dd></div>
      </dl>
    </section>}
    {action && <details className="g-surface g-record g-disclosure">
      <summary>Registrar ingreso o egreso</summary>
      <ActionForm action={action} label="Registrar movimiento">
        <div className="g-fields">
          <label>Tipo<select name="type"><option value="ingreso">Ingreso</option><option value="egreso">Egreso</option></select></label>
          <label>Monto en pesos<input name="amount" type="number" min="1" max="100000000" required /></label>
          <label>Fecha<input name="date" type="date" required /></label>
          <label>Cuenta<select name="account"><option value="cash">Efectivo</option><option value="bank">Banco</option></select></label>
          <label>Categoría<select name="category">{Object.entries({
            aportes: 'Aportes', actividades: 'Actividades', servicios: 'Servicios', insumos: 'Insumos', otros: 'Otros',
          }).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
          <label>Concepto<input name="description" minLength={3} maxLength={240} required /></label>
        </div>
      </ActionForm>
    </details>}
    <form className="g-filter">
      <input type="hidden" name="s" value="cuotas" /><input type="hidden" name="vista" value="caja" />
      <label>Buscar concepto<input name="buscar" type="search" defaultValue={filters.search} /></label>
      <label>Desde<input name="desde" type="date" defaultValue={filters.from} /></label>
      <label>Hasta<input name="hasta" type="date" defaultValue={filters.to} /></label>
      <label>Tipo<select name="tipo" defaultValue={filters.type}><option value="">Todos</option><option value="ingreso">Ingresos</option><option value="egreso">Egresos</option></select></label>
      <button className="g-button g-secondary" type="submit">Filtrar</button>
    </form>
    <section className="g-surface">
      <div className="g-surface-head"><h2>Movimientos de caja</h2>
        {canExport && <a href={'/api/gestion/caja-csv?' + params}>Exportar CSV</a>}
      </div>
      {entries.data?.length ? <div className="g-table-scroll">
        <table><thead><tr>{['Fecha','Concepto','Tipo','Categoría','Cuenta','Monto neto'].map((item) => <th scope="col" key={item}>{item}</th>)}</tr></thead>
          <tbody>{entries.data.map((row) => <tr key={row.id}>
            <td>{row.date}</td><td>{row.description}</td><td>{row.type === 'ingreso' ? 'Ingreso' : 'Egreso'}</td>
            <td>{row.category ?? '—'}</td><td>{accounts[row.account_code] ?? row.account_code}</td><td>{currency.format(Number(row.net_amount))}</td>
          </tr>)}</tbody></table>
      </div> : <p className="g-empty">Sin movimientos para esos filtros.</p>}
      <nav className="g-pagination" aria-label="Páginas del libro de caja">
        {filters.page > 1 ? <Link href={url(filters.page - 1)}>Anterior</Link> : <span />}
        <span>Página {filters.page} de {pages}</span>
        {filters.page < pages && <Link href={url(filters.page + 1)}>Siguiente</Link>}
      </nav>
    </section>
  </>;
}
