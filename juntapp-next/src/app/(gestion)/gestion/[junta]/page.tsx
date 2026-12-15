import BrandLogo from '@/components/brand/BrandLogo';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { positions, qrDemoEnabled, requireMandate, uuidPattern } from '@/lib/junta-v2';
import { currentChileBillingPeriod } from '@/lib/billing-period';
import ActionForm from '@/components/gestion/ActionForm';
import MandateForm from '@/components/gestion/MandateForm';
import { capabilityLabels } from '@/lib/junta-capability-labels';
import HomeField from '@/components/gestion/HomeField';
import ManualPayment from '@/components/gestion/ManualPayment';
import ImportMembers from '@/components/gestion/ImportMembers';
import PilotImport, { type Batch } from '@/components/gestion/PilotImport';
import { adjustDueRate } from './office-actions';
import OfficeDocuments from '@/components/gestion/OfficeDocuments';
import OfficeReports from '@/components/gestion/OfficeReports';
import GuestExceptions from '@/components/gestion/GuestExceptions';
import AnnouncementComposer from '@/components/gestion/AnnouncementComposer';
import Ledger from '@/components/gestion/Ledger';
import { ledgerFilters } from '@/lib/junta-ledger';
import PilotTreasury from '@/components/gestion/PilotTreasury';
import { gridArgs, treasuryQuery, type Grid, type TreasuryQuery } from '@/lib/pilot-treasury';
import PayPassAdmin from '@/components/gestion/PayPassAdmin';
import WebsiteBuilder from '@/components/website/WebsiteBuilder';
import { endMember, readmitMember, removePortalEntry, saveHome, saveLedgerMovement, saveMandate, saveMember, savePortalEntry } from './actions';
import '@/components/website/builder.css';

const PAGE_SIZE=15;
const money=new Intl.NumberFormat('es-CL',{style:'currency',currency:'CLP'});
const dateLabel=(date:string|null)=>date ? new Intl.DateTimeFormat('es-CL',{dateStyle:'medium',timeZone:'UTC'}).format(new Date(date)) : '—';
const menu=[
  {key:'socios',label:'Socios',cap:'roster.read',icon:'users'},
  {key:'domicilios',label:'Domicilios',cap:'homes.read',icon:'home'},
  {key:'cuotas',label:'Tesorería',cap:'finance.read',icon:'money'},
  {key:'importar',label:'Importaciones',cap:'roster.write',icon:'file'},
  {key:'directiva',label:'Cargos y permisos',cap:'mandates.manage',icon:'key'},
  {key:'documentos',label:'Secretaría',cap:'documents.manage',icon:'file'},
  {key:'comunicaciones',label:'Comunicaciones',cap:'community.publish',icon:'globe'},
  {key:'portal',label:'Portal público',cap:'portal.edit',icon:'globe'},
];
const kinds={activity:'Actividad',benefit:'Beneficio',board:'Directiva',transparency:'Transparencia'};
const roleLabel=(role:string)=>positions[role as keyof typeof positions] ?? role;
type HistoryRow={name?:string;address?:string;started_at:string;ended_at:string|null;source:string};
type Member={id:string;name:string;rut:string|null;registration_number:string|null;joined_on:string|null;ended_at:string|null;exit_reason:string|null;source:string;email:string|null;phone:string|null;account_id:string|null;household_id:string|null;address?:string;history?:HistoryRow[]};
type Home={id:string;address:string;address_line?:string;unit:string|null;resident_count?:number;history?:HistoryRow[];dues?:{period:string;amount:number;status:string;payment_source?:string}[]};
type Entry={id:string;kind:keyof typeof kinds;title:string;body:string;event_on:string|null;document_path:string|null;published:boolean};
type PageData<T>={rows:T[];total:number;detail:T|null};
type Query=TreasuryQuery & {s?:string;id?:string;action?:string;modo?:string;vista?:string;desde?:string;hasta?:string;tipo?:string;buscar?:string;mov?:string;categoria?:string;estado?:string};
const dueStatus:Record<string,string>={paid:'Pagada',pending:'Pendiente',preference_created:'En proceso',rejected:'Rechazada',refunded:'Reembolsada'};

export default async function GestionPage({params,searchParams}:{params:Promise<{junta:string}>;searchParams:Promise<Query>}) {
  const [{junta},query]=await Promise.all([params,searchParams]);
  const mandate=await requireMandate(junta);
  const has=(cap:string)=>mandate.capabilities.includes(cap);
  const accessible=menu.filter(item=>has(item.cap) || (item.key==='importar' && has('finance.manual')));
  const tab=accessible.find(item=>item.key===query.s) ?? (query.s==='editor' && has('portal.edit') ? accessible.find(item=>item.key==='portal') : accessible[0]);
  const section=query.s==='editor' && tab?.key==='portal' ? 'editor' : tab?.key;
  const title=section==='editor' ? 'Diseño y noticias' : tab?.label ?? 'Panel de directiva';
  const q=(query.q??'').slice(0,150);
  const status=['active','archived'].includes(query.status??'') ? query.status! : 'all';
  const page=Math.min(10000,Math.max(1,parseInt(query.page??'1',10)||1));
  const selected=uuidPattern.test(query.id??'') ? query.id! : null;
  const root='/gestion/'+junta;
  const link=(values:Record<string,string|number|null>)=>{
    const search=new URLSearchParams();
    for(const [key,val] of Object.entries({s:section,q,status,page,...values})) if(val!==null && val!==undefined && val!=='') search.set(key,String(val));
    return root+'?'+search.toString();
  };
  const client=await createClient();

  async function renderContent() {
    if(section==='documentos') return <OfficeDocuments junta={junta} selected={selected} create={query.action==='new'}
      search={q} category={(query.categoria??'').slice(0,70)} archived={query.estado==='archivo'} page={page} canPublish={has('portal.publish')}/>;
    if(section==='comunicaciones'){
      const {data,error}=await client.from('announcements').select('id,title,category,content,date').eq('junta_id',junta).order('date',{ascending:false}).order('id').limit(25);
      if(error)return <p role="alert" className="g-alert">No se pudieron consultar los comunicados.</p>;
      return <>
        <div className="g-tools-actions">{has('portal.edit')&&<Link className="g-button g-secondary" href={root+'?s=portal'}>Actividades y beneficios del portal</Link>}</div>
        <section className="g-surface g-record"><h2>Nuevo comunicado</h2><AnnouncementComposer junta={junta}/></section>
        <section className="g-surface g-record"><h2>Comunicados recientes</h2>
          {data?.length?data.map(item=><article key={item.id}><h3>{item.title}</h3><p>{item.content}</p><small>{item.date}</small></article>):
            <p>Sin comunicados publicados.</p>}
        </section>
      </>;
    }
    if (section==='importar') {
      const {data,error}=await client.rpc('pilot_import_batches',{p_junta:junta});
      if(error) return <p className="g-alert" role="alert">No pudimos cargar las importaciones.</p>;
      return <PilotImport junta={junta} roster={has('roster.write')} dues={has('finance.manual')}
        initialMode={query.modo==='dues'?'dues':undefined} batches={(data??[]) as Batch[]}/>;
    }
    if (section==='cuotas') {
      const cash = query.vista === 'caja';
      const reports = query.vista === 'rendiciones';
      const reconciliation=query.vista==='conciliacion';
      const movement = /^\d{1,15}$/.test(query.mov??'') ? Number(query.mov) : null;
      const nav = <nav aria-label="Vistas de Tesorería" className="g-tools-actions">
        <Link className="g-button g-secondary" aria-current={!cash&&!reports&&!reconciliation ? 'page' : undefined} href={root+'?s=cuotas'}>Control de cuotas</Link>
        <Link className="g-button g-secondary" aria-current={cash ? 'page' : undefined} href={root+'?s=cuotas&vista=caja'}>Libro de caja</Link>
        <Link className="g-button g-secondary" aria-current={reports ? 'page' : undefined} href={root+'?s=cuotas&vista=rendiciones'}>Rendiciones</Link>
        <Link className="g-button g-secondary" aria-current={reconciliation ? 'page' : undefined} href={root+'?s=cuotas&vista=conciliacion'}>Conciliación de invitados</Link>
      </nav>;
      if (reconciliation) return <>{nav}<GuestExceptions junta={junta}/></>;
      if (reports) return <>{nav}<OfficeReports junta={junta} id={selected} canWrite={has('finance.ledger')} canExport={has('finance.export')}/></>;
      if (cash) return <>{nav}<Ledger junta={junta} filters={ledgerFilters(query)}
        action={has('finance.ledger') ? saveLedgerMovement.bind(null,junta) : undefined} canExport={has('finance.export')}
        canReverse={has('finance.reverse')} movement={movement} /></>;
      const filters=treasuryQuery(query);
      const [{data,error},rate]=await Promise.all([
        client.rpc('pilot_treasury_grid',gridArgs(junta,filters,(filters.page-1)*20,20)),
        has('finance.settings')?client.from('juntas').select('monthly_due_amount').eq('id',junta).maybeSingle():Promise.resolve({data:null}),
      ]);
      if(error) return <p className="g-alert" role="alert">No pudimos cargar la cuadrícula. Revisa los filtros.</p>;
      return <>{nav}{rate.data&&<details className="g-surface g-record g-disclosure"><summary>Tarifa de cuotas</summary>
        <ActionForm action={adjustDueRate.bind(null,junta)} label="Actualizar tarifa">
          <label>Monto mensual en pesos<input name="monto" type="number" min="500" max="1000000" defaultValue={rate.data.monthly_due_amount} required/></label>
        </ActionForm></details>}<PilotTreasury key={filters.page+':'+filters.from+':'+filters.months+':'+filters.street+':'+filters.status}
        junta={junta} grid={data as Grid} filters={filters} manual={has('finance.manual')} canExport={has('finance.export')} qr={has('qr.manage')&&qrDemoEnabled()}/></>;
    }
    if (section==='socios') {
      const [listing,homesResult,affiliations]=await Promise.all([
        client.rpc('directory_page',{p_junta:junta,p_kind:'members',p_query:q,p_state:status,p_offset:(page-1)*PAGE_SIZE,p_limit:PAGE_SIZE,p_selected:selected}),
        (selected || query.action==='new') ? client.rpc('directory_page',{p_junta:junta,p_kind:'homes',p_limit:20}) : Promise.resolve({data:null}),
        selected ? client.rpc('directory_affiliation_history',{p_junta:junta,p_membership:selected}) : Promise.resolve({data:null,error:null}),
      ]);
      if(listing.error) return <p role="alert" className="g-alert">No se pudo cargar el padrón. Vuelve a intentarlo.</p>;
      const {rows,total,detail}=listing.data as PageData<Member>;
      const homes=(homesResult.data?.rows??[]) as Home[];
      const showForm=(query.action==='new' || Boolean(detail && !detail.ended_at)) && has('roster.write');
      const selectedHome=detail?.household_id ? {id:detail.household_id,address:detail.address ?? 'Domicilio actual'} : undefined;
      return <>
        <div className="g-tools">
          <form className="g-filter" method="get"><input type="hidden" name="s" value="socios" /><label>Buscar socios<input type="search" name="q" defaultValue={q} placeholder="Nombre, RUT o N.º" /></label><label>Estado<select name="status" defaultValue={status}><option value="all">Todos</option><option value="active">Activos</option><option value="archived">Históricos</option></select></label><button className="g-button g-secondary">Buscar</button></form>
          <div className="g-tools-actions">{has('roster.export') && <a className="g-button g-secondary" href={'/api/gestion/export?'+new URLSearchParams({junta,q,status})}>Exportar CSV</a>}{has('roster.write') && <Link className="g-button" href={link({action:'new',id:null})}>Inscribir socio</Link>}</div>
        </div>
        {showForm && <section className="g-surface g-record"><div className="g-surface-head"><h2>{detail?'Editar socio':'Nueva inscripción'}</h2><Link href={link({id:null,action:null})}>Cerrar ficha</Link></div>
          <ActionForm action={saveMember.bind(null,junta,detail?.id??null)} label={detail?'Guardar cambios':'Guardar inscripción'}>
            <div className="g-fields">
              <label>Nombre completo<input name="name" defaultValue={detail?.name} required maxLength={180} /></label>
              <label>RUT <small>Opcional</small><input name="rut" defaultValue={detail?.rut??''} placeholder="Sin puntos o con guion" /></label>
              <label>Correo <small>Opcional</small><input type="email" name="email" defaultValue={detail?.email??''} /></label>
              <label>Teléfono <small>Opcional</small><input name="phone" type="tel" defaultValue={detail?.phone??''} maxLength={40} /></label>
              <label>Fecha de incorporación<input type="date" name="joined_on" defaultValue={detail ? detail.joined_on??'' : new Intl.DateTimeFormat('en-CA',{timeZone:'America/Santiago',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())} required={!detail} /></label>
              <label>Número de inscripción <small>Opcional</small><input name="registration_number" defaultValue={detail?.registration_number??''} maxLength={50} /></label>
              <HomeField junta={junta} homes={homes} initial={selectedHome} />
            </div>
          </ActionForm>
        </section>}
        {selected && !detail && <p role="status">El registro seleccionado no está disponible.</p>}
        {detail && <section className="g-surface g-record"><div className="g-surface-head"><h2>Historial de {detail.name}</h2><Link href={link({id:null})}>Cerrar ficha</Link></div>
          <p>{detail.ended_at?'Baja del '+dateLabel(detail.ended_at)+'. '+detail.exit_reason:detail.joined_on?'Afiliación activa desde '+dateLabel(detail.joined_on)+'.':'Afiliación activa. Fecha de incorporación sin registrar.'} {detail.account_id?'Cuenta vinculada.':'Sin cuenta de acceso.'}</p>
          {affiliations.data?.length>1 && <ul aria-label="Afiliaciones anteriores">
            {(affiliations.data as {id:string;registration_number:string|null;joined_on:string|null;ended_at:string|null}[]).map(row=><li key={row.id}>
              <Link href={link({id:row.id,action:null})}>{row.registration_number ? 'Inscripción '+row.registration_number : 'Inscripción'} · {dateLabel(row.joined_on)} · {row.ended_at ? 'Histórica' : 'Activa'}</Link>
            </li>)}
          </ul>}
          <History rows={detail.history} />
          {detail.ended_at && has('roster.write') && !affiliations.error && !(affiliations.data??[]).some((row:{ended_at:string|null})=>!row.ended_at)
            && <details className="g-disclosure"><summary>Nueva inscripción</summary>
              <ActionForm action={readmitMember.bind(null,junta,detail.id)} label="Confirmar nueva inscripción">
                <label>Fecha de reincorporación<input type="date" name="joined_on" required /></label>
                <label>Nuevo número de inscripción <small>Opcional</small><input name="registration_number" maxLength={50} /></label>
              </ActionForm>
            </details>}
          {showForm && <details className="g-disclosure"><summary>Dar de baja</summary><ActionForm action={endMember.bind(null,junta,detail.id)} label="Confirmar baja" danger><label>Motivo<textarea name="reason" minLength={3} maxLength={500} required /></label></ActionForm></details>}
        </section>}
        {query.action==='import' && has('roster.write') && <section className="g-surface g-record"><div className="g-surface-head"><h2>Importar padrón</h2><Link href={link({action:null})}>Cerrar importación</Link></div><ImportMembers junta={junta} /></section>}
        <section className="g-surface"><div className="g-surface-head"><h2>Padrón de socios <small>{total} {total===1?'registro':'registros'}</small></h2>{has('roster.write') && <Link href={root+'?s=importar'}>Importar Excel o CSV</Link>}</div>
          {rows.length ? <div className="g-table-scroll"><table><thead><tr><th scope="col">Socio</th><th scope="col">Domicilio</th><th scope="col">Incorporación</th><th scope="col">Estado</th><th scope="col"><span className="g-sr">Operación</span></th></tr></thead><tbody>
            {rows.map(row=><tr key={row.id}><td><strong>{row.name}</strong><small>{row.rut??'Sin RUT registrado'}{row.registration_number?' · N.º '+row.registration_number:''}</small></td><td>{row.address??'Sin domicilio'}</td><td>{dateLabel(row.joined_on)}</td><td><span className={'g-status '+(row.ended_at?'is-muted':'')}>{row.ended_at?'Histórico':'Activo'}</span></td><td><Link aria-label={'Abrir ficha de '+row.name} href={link({id:row.id,action:null})}>Abrir ficha</Link></td></tr>)}
          </tbody></table></div> : <p className="g-empty">No hay socios que coincidan con estos filtros.</p>}
          <Pagination page={page} total={total} link={link} />
        </section>
      </>;
    }
    if(section==='domicilios') {
      const {data,error}=await client.rpc('directory_page',{p_junta:junta,p_kind:'homes',p_query:q,p_offset:(page-1)*PAGE_SIZE,p_limit:PAGE_SIZE,p_selected:selected});
      if(error) return <p role="alert" className="g-alert">No pudimos cargar los domicilios.</p>;
      const {rows,total,detail}=data as PageData<Home>;
      return <>
        <div className="g-tools"><form className="g-filter" method="get"><input type="hidden" name="s" value="domicilios" /><label>Buscar dirección<input type="search" name="q" defaultValue={q} placeholder="Calle, número o unidad" /></label><button className="g-button g-secondary">Buscar</button></form>{has('homes.write')&&<Link className="g-button" href={link({action:'new',id:null})}>Agregar domicilio</Link>}</div>
        {(query.action==='new'||detail) && <section className="g-surface g-record"><div className="g-surface-head"><h2>{detail?.address??'Nuevo domicilio'}</h2><Link href={link({id:null,action:null})}>Cerrar ficha</Link></div>
          {has('homes.write') && <ActionForm action={saveHome.bind(null,junta,detail?.id??null)} label={detail?'Guardar domicilio':'Crear domicilio'}>
            <div className="g-fields"><label>Calle y número<input name="address" required defaultValue={detail?.address_line} maxLength={180} /></label><label>Unidad <small>Opcional</small><input name="unit" placeholder="Depto. 12, casa B…" defaultValue={detail?.unit??''} maxLength={40} /></label></div>
          </ActionForm>}
          {detail?.history && <><h3>Residentes e historial</h3><History rows={detail.history} /></>}
          {detail?.dues && <><h3>Historial de cuotas</h3>{detail.dues.length?<div className="g-table-scroll"><table><thead><tr><th scope="col">Período</th><th scope="col">Monto</th><th scope="col">Estado</th></tr></thead><tbody>{detail.dues.map(d=><tr key={d.period}><td>{dateLabel(d.period)}</td><td>{money.format(d.amount)}</td><td>{dueStatus[d.status]??d.status}{d.payment_source==='historical'?' · Histórica':''}</td></tr>)}</tbody></table></div>:<p>Este domicilio no tiene cuotas registradas.</p>}</>}
          {detail && has('finance.manual') && <details className="g-disclosure"><summary>Registrar pago manual</summary><ManualPayment household={detail.id} defaultMonth={currentChileBillingPeriod()} /></details>}
          {detail && has('qr.manage') && qrDemoEnabled() && <PayPassAdmin junta={junta} household={detail.id} slug={mandate.slug} />}
        </section>}
        <section className="g-surface"><div className="g-surface-head"><h2>Domicilios <small>{total} {total===1?'registro':'registros'}</small></h2></div>
          {rows.length?<div className="g-table-scroll"><table><thead><tr><th scope="col">Dirección</th><th scope="col">Unidad</th><th scope="col">Residentes</th><th scope="col"><span className="g-sr">Operación</span></th></tr></thead><tbody>{rows.map(row=><tr key={row.id}><td><strong>{row.address_line}</strong></td><td>{row.unit??'—'}</td><td>{row.resident_count}</td><td><Link aria-label={'Ver domicilio '+row.address} href={link({id:row.id,action:null})}>Ver domicilio</Link></td></tr>)}</tbody></table></div>:<p className="g-empty">No encontramos domicilios con esa dirección.</p>}
          <Pagination page={page} total={total} link={link}/>
        </section>
      </>;
    }
    if(section==='directiva'){
      const [grants,people,effective]=await Promise.all([
        client.from('junta_mandates').select('id,account_id,position,starts_at,expires_at,revoked_at,granted_by,revoked_by,custom_capabilities').eq('junta_id',junta).order('starts_at',{ascending:false}).limit(100),
        client.rpc('junta_mandate_candidates',{p_junta:junta}),
        client.rpc('junta_mandate_permissions',{p_junta:junta}),
      ]);
      if(grants.error||people.error||effective.error) return <p className="g-alert" role="alert">No pudimos cargar los cargos de la junta.</p>;
      const accounts=new Map(((people.data??[]) as {account_id:string;name:string}[]).map(row=>[row.account_id,row.name]));
      for(const grant of grants.data??[]) if(!accounts.has(grant.account_id)) accounts.set(grant.account_id,'Cuenta de directiva');
      const access = new Map(((effective.data??[]) as {account_id:string;capabilities:string[]}[]).map(row=>[row.account_id,row.capabilities]));
      const current = (grants.data??[]).filter(row=>!row.revoked_at);
      return <>
        <section className="g-surface g-record"><div className="g-surface-head"><h2>Asignar, traspasar o revocar un cargo</h2></div>
          <MandateForm action={saveMandate.bind(null,junta)} accounts={[...accounts]} current={current} />
        </section>
        <section className="g-surface"><div className="g-surface-head"><h2>Accesos actuales</h2></div>
          <div className="g-table-scroll"><table><thead><tr><th scope="col">Cuenta</th><th scope="col">Cargo</th><th scope="col">Vencimiento</th><th scope="col">Permisos efectivos</th></tr></thead>
            <tbody>{current.map(row=><tr key={row.id}><td>{accounts.get(row.account_id)}</td><td>{roleLabel(row.position)}</td>
              <td>{row.expires_at ? dateLabel(row.expires_at) : 'Sin vencimiento'}</td>
              <td>{access.get(row.account_id)?.map(cap=>capabilityLabels[cap]??cap).join(' · ') || 'Sin permisos efectivos'}</td>
            </tr>)}</tbody></table></div>
        </section>
        <section className="g-surface"><div className="g-surface-head"><h2>Historial de cargos</h2></div>
          <div className="g-table-scroll"><table><thead><tr><th scope="col">Cuenta</th><th scope="col">Cargo</th><th scope="col">Desde</th><th scope="col">Asignó</th><th scope="col">Permisos configurados</th><th scope="col">Revocación</th></tr></thead>
            <tbody>{grants.data?.map(row=><tr key={row.id}><td>{accounts.get(row.account_id)}</td><td>{roleLabel(row.position)}</td>
              <td>{dateLabel(row.starts_at)}</td><td>{row.granted_by ? accounts.get(row.granted_by) ?? 'Cuenta histórica' : 'Registro anterior'}</td>
              <td>{row.custom_capabilities===null ? 'Predeterminados del cargo' : (row.custom_capabilities as string[]).map(cap=>capabilityLabels[cap]??cap).join(' · ') || 'Sin permisos'}</td>
              <td>{row.revoked_at ? dateLabel(row.revoked_at)+' · '+(accounts.get(row.revoked_by)??'Cuenta histórica') : '—'}</td>
            </tr>)}</tbody></table></div>
        </section>
      </>;
    }
    if(section==='editor'){
      const [entitlement,site]=await Promise.all([client.rpc('portal_entitled',{p_junta:junta}),client.from('website_pages').select('*').eq('junta_id',junta).maybeSingle()]);
      if(!entitlement.data) return <p className="g-empty">La junta no tiene habilitado el sitio web.</p>;
      if(site.error) return <p className="g-alert" role="alert">No pudimos cargar el editor.</p>;
      return <><p><Link href={link({s:'portal',id:null})}>← Volver a contenidos</Link></p><WebsiteBuilder juntaId={junta} juntaName={mandate.name} slug={mandate.slug} plan="juntapp_web" initial={site.data} canPublish={has('portal.publish')} skipNotification /></>;
    }
    if(section==='portal'){
      const [entitlement,entries]=await Promise.all([client.rpc('portal_entitled',{p_junta:junta}),client.from('portal_entries').select('*').eq('junta_id',junta).order('created_at',{ascending:false}).limit(100)]);
      if(!entitlement.data) return <p className="g-empty">La junta no tiene habilitado el portal público.</p>;
      if(entries.error) return <p className="g-alert" role="alert">No pudimos leer los contenidos.</p>;
      const listing=(entries.data??[]) as Entry[];
      const entry=listing.find(item=>item.id===selected);
      return <>
        <div className="g-tools"><div className="g-tools-actions"><Link className="g-button g-secondary" href={'/junta/'+mandate.slug}>Ver portal</Link><Link className="g-button g-secondary" href={link({s:'editor',id:null,action:null})}>Diseño y noticias</Link></div><Link className="g-button" href={link({action:'new',id:null})}>Nuevo contenido</Link></div>
        {(query.action==='new'||entry) && <section className="g-surface g-record"><div className="g-surface-head"><h2>{entry?'Editar contenido':'Nuevo contenido'}</h2><Link href={link({id:null,action:null})}>Cerrar</Link></div>
          <ActionForm action={savePortalEntry.bind(null,junta,entry?.id??null)} label="Guardar contenido"><div className="g-fields">
            <label>Sección<select name="kind" defaultValue={entry?.kind}>{Object.entries(kinds).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
            <label>Título<input name="title" defaultValue={entry?.title} maxLength={160} required /></label>
            <label>Fecha <small>Opcional</small><input type="date" name="event_on" defaultValue={entry?.event_on??''} /></label>
            <label>PDF <small>Solo Transparencia</small><input type="file" name="document" accept="application/pdf,.pdf" />{entry?.document_path && <small>Hay un PDF asociado.</small>}</label>
            <label className="g-wide">Descripción<textarea name="body" defaultValue={entry?.body} maxLength={3000} /></label>
            {has('portal.publish') && <label className="g-checkbox"><input type="checkbox" name="published" defaultChecked={entry?.published} /> Publicar en el portal público</label>}
          </div></ActionForm>
          {entry && <details className="g-disclosure"><summary>Retirar contenido</summary><ActionForm action={removePortalEntry.bind(null,junta,entry.id)} label="Confirmar retiro" danger><p>El contenido dejará de estar disponible en el portal.</p></ActionForm></details>}
        </section>}
        <section className="g-surface"><div className="g-surface-head"><h2>Contenidos del portal</h2></div>
          {listing.length?<div className="g-table-scroll"><table><thead><tr><th scope="col">Título</th><th scope="col">Sección</th><th scope="col">Estado</th><th scope="col"><span className="g-sr">Operación</span></th></tr></thead><tbody>{listing.map(item=><tr key={item.id}><td><strong>{item.title}</strong></td><td>{kinds[item.kind]}</td><td><span className={'g-status '+(item.published?'':'is-muted')}>{item.published?'Publicado':'Borrador'}</span></td><td>{(!item.published||has('portal.publish'))&&<Link href={link({id:item.id,action:null})}>Editar</Link>}</td></tr>)}</tbody></table></div>:<p className="g-empty">Todavía no hay actividades, documentos ni beneficios.</p>}
        </section>
      </>;
    }
    return <p className="g-empty">Tu cargo no tiene secciones habilitadas.</p>;
  }

  async function signOut(){
    'use server';
    await (await createClient()).auth.signOut();
    redirect('/login?destino=gestion');
  }

  return <div className="g-shell">
    <a className="g-skip" href="#gestion-contenido">Ir a contenido</a>
    <aside className="g-sidebar">
      <Link className="g-brand" href="/gestion"><BrandLogo className="g-brand-logo" dark /></Link>
      <div className="g-junta"><strong>{mandate.name}</strong><span>{roleLabel(mandate.position)}</span></div>
      <nav aria-label="Gestión de la junta">
        {accessible.map(item=><Link key={item.key} href={root+'?s='+item.key} aria-current={tab?.key===item.key?'page':undefined}><Icon kind={item.icon}/>{item.label}</Link>)}
      </nav>
      <div className="g-side-footer"><Link href="/gestion">Cambiar de junta</Link><form action={signOut}><button>Cerrar sesión</button></form></div>
    </aside>
    <main id="gestion-contenido" className="g-main">
      <header className="g-header"><div><span className="g-context">{mandate.name}</span><h1>{title}</h1><p>{section==='socios'?'Administra inscripciones, bajas y residencias.':section==='domicilios'?'Consulta viviendas, residentes y cuotas por dirección.':section==='directiva'?'Otorga y revoca acceso administrativo.':section==='documentos'?'Organiza documentos privados y publica versiones aprobadas.':section==='comunicaciones'?'Publica avisos para los vecinos.':section==='portal'?'Administra qué contenidos puede ver la comunidad.':section==='cuotas'?'Consulta y registra cuotas por domicilio y período.':section==='importar'?'Revisa la información de origen antes de registrar un lote.':'Personaliza la portada, el contacto y las noticias.'}</p></div></header>
      {await renderContent()}
    </main>
  </div>;
}

function History({rows}:{rows?:HistoryRow[]}) {
  return rows?.length ? <ul className="g-history">{rows.map((item,index)=><li key={index}><strong>{item.name??item.address}</strong><span>{dateLabel(item.started_at)} · {item.ended_at?dateLabel(item.ended_at):'Vigente'}{item.source==='legacy'?' · Histórico':''}</span></li>)}</ul>:<p>Sin residencias registradas.</p>;
}
function Pagination({page,total,link}:{page:number;total:number;link:(query:Record<string,string|number|null>)=>string}) {
  const pages=Math.max(1,Math.ceil(total/PAGE_SIZE));
  return <nav className="g-pagination" aria-label="Paginación">{page>1?<Link href={link({page:page-1,id:null,action:null})}>Anterior</Link>:<span/>}<span>Página {page} de {pages}</span>{page<pages?<Link href={link({page:page+1,id:null,action:null})}>Siguiente</Link>:<span/>}</nav>;
}
function Icon({kind}:{kind:string}) {
  const paths:Record<string,string>={users:'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-4M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0m7 0a4 4 0 0 1-3 4',home:'M3 10l9-7 9 7v10H3z M9 20v-7h6v7',key:'M15.5 14a5.5 5.5 0 1 0-4-9.3 5.5 5.5 0 0 0-1 6.4l-7 7v3h3l2-2v-2h2l2.4-2.4',money:'M12 2v20m4-16H9a3 3 0 0 0 0 6h6a3 3 0 0 1 0 6H7',file:'M5 2h9l5 5v15H5z M14 2v6h5 M8 12h8m-8 4h8',globe:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM2 12h20m-10-10a15 15 0 0 1 0 20 15 15 0 0 1 0-20'};
  return <svg viewBox="0 0 24 24" aria-hidden="true" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round"><path d={paths[kind]}/></svg>;
}
