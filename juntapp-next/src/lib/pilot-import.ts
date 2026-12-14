export type Cell = string | number | boolean | Date | null;
export type Sheet = { sheet: string; data: Cell[][] };
export type RosterField = 'name' | 'registration_number' | 'rut' | 'address' | 'unit' | 'joined_on' | 'email' | 'phone';
export type RosterRow = Record<RosterField, string> & { row: number; skip?: boolean; distinct?: boolean; source_fields?: Record<string,string> };
export type Mapping = Record<RosterField, number>;
export type HistoryMonth = { period: string; paid: boolean | null };
export type HistoryRow = {
  row: number; address: string; residents: number | null; months: HistoryMonth[];
  paid_total: number | null; pending_total: number | null; paid_count: number | null; skip?: boolean;
};
export type ImportIssue = { row: number; name: string; status: 'new' | 'existing' | 'skip' | 'error'; errors: string[]; warnings: string[] };
export type ImportReport = { rows: ImportIssue[]; errors: number; warnings: number; summary: Record<string, number>; batch?: string; repeated?: boolean; review?: string };

export const fields: Record<RosterField, string> = {
  name: 'Nombre completo', registration_number: 'Número de inscripción', rut: 'RUT',
  address: 'Domicilio', unit: 'Unidad', joined_on: 'Fecha de incorporación', email: 'Correo', phone: 'Teléfono',
};
const aliases: Record<RosterField, string[]> = {
  name: ['nombre','nombres','nombre completo','socio','nombre y apellidos'],
  registration_number: ['inscripcion','registro','n de registro','no de registro','nro de registro','numero de registro',
    'numero inscripcion','numero de inscripcion','nro inscripcion','n de inscripcion','no de inscripcion'],
  rut: ['rut','run','cedula de identidad','cedula','rol unico tributario'],
  address: ['domicilio','direccion','direccion particular','direccion domicilio'],
  unit: ['unidad','depto','departamento','casa'],
  joined_on: ['incorporacion','fecha incorporacion','fecha de incorporacion','fecha ingreso','fecha de ingreso'],
  email: ['correo','correo electronico','email','e mail'],
  phone: ['telefono','celular','fono','telefono de contacto'],
};
const monthNames = [
  ['ene','enero'],['feb','febrero'],['mar','marzo'],['abr','abril'],['may','mayo'],['jun','junio'],
  ['jul','julio'],['ago','agosto'],['sep','sept','set','septiembre','setiembre'],['oct','octubre'],['nov','noviembre'],['dic','diciembre'],
];

function key(value: Cell | undefined) {
  return String(value ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
function text(value: Cell | undefined) {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value ?? '').trim();
}

export function rosterMapping(headers: Cell[] = []): Mapping {
  const keys = headers.map(key);
  return Object.fromEntries(Object.entries(aliases).map(([field, synonyms]) =>
    [field, keys.findIndex(value => synonyms.includes(value))])) as Mapping;
}
export function rosterHeader(rows: Cell[][]) {
  return rows.slice(0, 40).reduce((best, row, index) => {
    const match = rosterMapping(row);
    const score = match.name < 0 ? 0 : Object.values(match).filter(col => col >= 0).length;
    return score > best.score ? { index, score } : best;
  }, { index: 0, score: 0 });
}
const legacyHeaders = {
  edad: ['edad'], edad_actualizada: ['edad actualizada','edad actual'],
  estado_civil: ['estado civil'], ocupacion: ['profesion','ocupacion','profesion u ocupacion'],
  registro_firma: ['registro de firma','registro firma','firma','reg firma'],
};

export function rosterSourceColumns(headers: Cell[] = []) {
  const names = headers.map(key);
  return Object.entries(legacyHeaders).flatMap(([field, aliases]) => {
    const index = names.findIndex(name => aliases.includes(name));
    return index >= 0 ? [{ field, index, label: String(headers[index]) }] : [];
  });
}

export function parseRoster(rows: Cell[][], header: number, mapping: Mapping, keepSource = false): RosterRow[] {
  const fromSource = keepSource ? rosterSourceColumns(rows[header]) : [];
  const active = Object.values(mapping).filter(index => index >= 0);
  if (mapping.name < 0 || active.length !== new Set(active).size) {
    throw new Error('Selecciona la columna de nombre y asigna cada columna a un solo campo.');
  }
  return rows.slice(header + 1).flatMap((line, index) => {
    if (!line.some(cell => text(cell))) return [];
    const values = Object.fromEntries(Object.entries(mapping).map(([field, column]) => [field, text(line[column])])) as Record<RosterField, string>;
    const date = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(values.joined_on);
    if (date) values.joined_on = [date[3], date[2].padStart(2,'0'), date[1].padStart(2,'0')].join('-');
    const source = Object.fromEntries(fromSource.flatMap(({ field, index }) => {
      const item = text(line[index]);
      return item ? [[field,item]] : [];
    }));
    return [{ ...values, row: header + index + 2, ...(Object.keys(source).length ? {source_fields:source} : {}) }];
  });
}

export function readMonth(value: Cell | undefined): string | null {
  if (value instanceof Date) return value.toISOString().slice(0, 7) + '-01';
  const raw = String(value ?? '').trim();
  const iso = /^(20\d\d)-(0[1-9]|1[0-2])(?:-01)?$/.exec(raw);
  if (iso) return iso[1] + '-' + iso[2] + '-01';
  const spanish = /^([a-z]+) (20\d\d|\d\d)$/.exec(key(value));
  if (!spanish) return null;
  const month = monthNames.findIndex(names => names.includes(spanish[1]));
  if (month < 0) return null;
  const year = spanish[2].length === 2 ? '20' + spanish[2] : spanish[2];
  return year + '-' + String(month + 1).padStart(2,'0') + '-01';
}

function integer(value: Cell | undefined): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null;
  const stripped = String(value ?? '').trim().replace(/^\$\s*/, '').replace(/[.\s]/g, '');
  return /^\d+$/.test(stripped) && Number.isSafeInteger(Number(stripped)) ? Number(stripped) : null;
}
function payment(value: Cell | undefined, rate: number) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  if (['☑','✓','✔','✅'].includes(raw) || ['x','si','pagada','pagado','1','true'].includes(key(value)) || integer(value) === rate) return true;
  if (['☐','□','✗','no','pendiente','0','false','impaga','impago'].includes(raw.toLowerCase())) return false;
  throw new Error('Marca de pago no reconocida. Usa ☑/☐, pagado/pendiente o el valor de la cuota.');
}

export function historyHeader(rows: Cell[][]) {
  return rows.slice(0, 50).findIndex(row => row.some(cell => ['domicilio','direccion'].includes(key(cell))) && row.some(cell => readMonth(cell)));
}
export function historyRate(rows: Cell[][], header: number) {
  for (let n = 0; n < header; n++) {
    const col = rows[n].findIndex(cell => ['valor mensual','tarifa mensual','cuota mensual'].includes(key(cell)));
    if (col < 0) continue;
    const possible = [...rows[n].slice(col + 1, col + 3), ...(rows[n + 1] ?? []).slice(col, col + 2)];
    const rate = possible.map(integer).find(value => value !== null && value >= 500 && value <= 1_000_000);
    if (rate !== undefined) return rate;
  }
  return null;
}

export function parseHistory(rows: Cell[][], header: number, rate: number) {
  if (!Number.isInteger(rate) || rate < 500 || rate > 1_000_000) throw new Error('Ingresa un valor mensual válido y compáralo con la fuente.');
  const titles = rows[header] ?? [];
  const addresses = titles.map(key).findIndex(label => ['domicilio','direccion'].includes(label));
  const residents = titles.map(key).findIndex(label => ['habitantes','habitantes en bd','residentes'].includes(label));
  const paidTotal = titles.map(key).findIndex(label => ['total pagado','recaudacion','total recaudado'].includes(label));
  const pendingTotal = titles.map(key).findIndex(label => ['pendiente','total pendiente','por recaudar'].includes(label));
  const paidCount = titles.map(key).findIndex(label => ['meses pagados','cuotas pagadas'].includes(label));
  const periods = titles.flatMap((value, column) => {
    const month = readMonth(value);
    return month ? [{ month, column }] : [];
  });
  if (addresses < 0 || !periods.length || periods.length > 36 || new Set(periods.map(item => item.month)).size !== periods.length) {
    throw new Error('La cuadrícula requiere Domicilio y entre 1 y 36 meses distintos.');
  }
  const problems: ImportIssue[] = [];
  const source: HistoryRow[] = [];
  for (const [index, line] of rows.slice(header + 1).entries()) {
    if (!line.some(value => text(value))) continue;
    const number = header + index + 2;
    const address = text(line[addresses]);
    const errors: string[] = [];
    const months: HistoryMonth[] = [];
    for (const { month, column } of periods) {
      try { months.push({ period:month, paid:payment(line[column],rate) }); }
      catch { errors.push('Marca inválida en ' + month.slice(0, 7)); }
    }
    for (const [column, label] of [[residents,'habitantes'],[paidTotal,'total pagado'],[pendingTotal,'pendiente'],[paidCount,'meses pagados']] as const) {
      if (text(line[column]) && integer(line[column]) === null) errors.push('Valor inválido en ' + label);
    }
    if (errors.length) problems.push({ row:number, name:address, status:'error', errors, warnings:[] });
    source.push({ row:number, address, residents:integer(line[residents]), months,
      paid_total:integer(line[paidTotal]), pending_total:integer(line[pendingTotal]), paid_count:integer(line[paidCount]) });
  }
  return { source, problems, periods:periods.map(item => item.month).sort() };
}
