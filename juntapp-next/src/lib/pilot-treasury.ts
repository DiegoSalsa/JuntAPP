import { currentChileBillingPeriod } from './billing-period';

export const states = {
  all:'Todos',paid:'Pagada',overdue:'Vencida',current:'Del mes',future:'Futura',processing:'En proceso',refunded:'Devuelta o revertida',unrecorded:'Sin registro',
} as const;
export type DueState = Exclude<keyof typeof states, 'all'>;
export type GridCell = {period:string;state:DueState;amount:number;source:'historical'|'manual'|'mercadopago'|'sandbox'|null;receipt:string|null};
export type GridHome = {id:string;address:string;street:string;residents:number;cells:GridCell[]};
export type Grid = {
  rows:GridHome[];periods:string[];streets:string[];total:number;current:string;
  summary:{paid_count:number;paid_amount:number;historical_amount:number;accredited_amount:number;
    overdue_amount:number;current_amount:number;future_amount:number;processing_amount:number};
};
export const currency = new Intl.NumberFormat('es-CL',{style:'currency',currency:'CLP'});
export const monthLabel = (date:string) => new Intl.DateTimeFormat('es-CL',{month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(date));
export const sourceLabel = (source:GridCell['source']) => source==='historical'?'Histórica':source==='manual'?'Manual':source==='mercadopago'?'Mercado Pago':source==='sandbox'?'Proveedor simulado':'';

export type TreasuryQuery = { from?:string; months?:string; q?:string; street?:string; status?:string; page?:string };
export function treasuryQuery(query:TreasuryQuery) {
  const start = /^20\d{2}-(0[1-9]|1[0-2])$/.test(query.from??'') ? query.from! : offsetMonth(currentChileBillingPeriod(),-2);
  const months = Math.min(24,Math.max(1,Number.parseInt(query.months??'6',10)||6));
  const status = query.status && query.status!=='unrecorded' && Object.hasOwn(states,query.status) ? query.status : 'all';
  const page = Math.min(1000,Math.max(1,Number.parseInt(query.page??'1',10)||1));
  return {from:start,months,status,page,q:(query.q??'').trim().slice(0,150),street:(query.street??'').trim().slice(0,180)};
}
export type TreasuryFilters = ReturnType<typeof treasuryQuery>;

export function offsetMonth(month:string, offset:number) {
  const value = new Date(month+'-01T12:00:00Z');
  value.setUTCMonth(value.getUTCMonth()+offset);
  return value.toISOString().slice(0,7);
}

export function gridArgs(junta:string, filters:TreasuryFilters, offset:number, limit:number) {
  return {p_junta:junta,p_from:filters.from+'-01',p_months:filters.months,p_query:filters.q,
    p_street:filters.street,p_state:filters.status,p_offset:offset,p_limit:limit};
}
export function gridParams(filters:TreasuryFilters, page=1) {
  return new URLSearchParams({s:'cuotas',from:filters.from,months:String(filters.months),
    q:filters.q,street:filters.street,status:filters.status,page:String(page)});
}
