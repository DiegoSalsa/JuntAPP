import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { officeFileAccept } from '@/lib/office-files';
import { changeOfficeDocument, saveOfficeDocument } from '@/app/(gestion)/gestion/[junta]/office-actions';
import ActionForm from './ActionForm';

type Version = { id:string; revision:number; original_name:string; created_at:string };
type Doc = { id:string; title:string; category:string; archived_at:string|null; published_version:string|null };

export default async function OfficeDocuments({ junta, selected, create, search, category, archived, page, canPublish }: {
  junta:string; selected:string|null; create:boolean; search:string; category:string; archived:boolean; page:number; canPublish:boolean;
}){
  const client=await createClient();
  const root='/gestion/'+junta+'?s=documentos';
  const filters=new URLSearchParams({q:search,categoria:category,estado:archived?'archivo':'activos'});
  const listUrl=root+'&'+filters;
  const offset=(page-1)*20;
  let query=client.from('office_documents').select('id,title,category,archived_at,published_version',{count:'exact'})
    .eq('junta_id',junta).order('created_at',{ascending:false}).order('id').range(offset,offset+19);
  query=archived?query.not('archived_at','is',null):query.is('archived_at',null);
  if(search) query=query.ilike('title','%'+search.replace(/[\\%_*]/g,'')+'%');
  if(category) query=query.ilike('category',category.replace(/[\\%_*]/g,''));
  const [listing,detail,versions]=await Promise.all([
    query,
    selected?client.from('office_documents').select('id,title,category,archived_at,published_version').eq('junta_id',junta).eq('id',selected).maybeSingle():Promise.resolve({data:null}),
    selected?client.from('office_document_versions').select('id,revision,original_name,created_at').eq('junta_id',junta)
      .eq('document_id',selected).order('revision',{ascending:false}).limit(50):Promise.resolve({data:[]}),
  ]);
  if(listing.error) return <p className="g-alert" role="alert">No se pudieron consultar los documentos.</p>;
  const document=detail.data as Doc|null;
  const history=(versions.data??[]) as Version[];
  return <>
    <div className="g-tools">
      <form className="g-filter" method="get">
        <input type="hidden" name="s" value="documentos"/>
        <label>Buscar documento<input type="search" name="q" defaultValue={search}/></label>
        <label>Categoría<input name="categoria" defaultValue={category}/></label>
        <label>Estado<select name="estado" defaultValue={archived?'archivo':'activos'}><option value="activos">Activos</option><option value="archivo">Archivo</option></select></label>
        <button className="g-button g-secondary">Buscar</button>
      </form>
      <div className="g-tools-actions">
        <Link className="g-button" href={listUrl+'&action=new'}>Nuevo documento</Link>
        <a className="g-button g-secondary" href={'/api/gestion/documentos-csv?junta='+junta}>Exportar inventario</a>
      </div>
    </div>
    {create&&<section className="g-surface g-record"><h2>Nuevo documento</h2>
      <ActionForm action={saveOfficeDocument.bind(null,junta,null)} label="Guardar documento">
        <DocumentFields/>
      </ActionForm>
    </section>}
    {document&&<section className="g-surface g-record">
      <div className="g-surface-head"><h2>{document.title}</h2><Link href={listUrl}>Cerrar ficha</Link></div>
      <p>{document.category} · {document.archived_at?'Archivado':document.published_version?'Tiene una versión pública':'Privado'}</p>
      <h3>Historial de versiones</h3>
      <ul>{history.map(item=><li key={item.id}>
        <a href={'/api/gestion/archivo/'+item.id+'?junta='+junta+'&seccion=secretaria'}>Versión {item.revision} · {item.original_name}</a>
        {document.published_version===item.id && <span> · Publicada</span>}
        {canPublish && !document.archived_at && document.published_version!==item.id &&
          <ActionForm action={changeOfficeDocument.bind(null,junta,document.id,'publish',item.id)} label={'Publicar versión '+item.revision}/>}
      </li>)}</ul>
      {!document.archived_at && <details className="g-disclosure"><summary>Agregar nueva versión</summary>
        <ActionForm action={saveOfficeDocument.bind(null,junta,document.id)} label="Guardar versión"><DocumentFields document={document}/></ActionForm>
      </details>}
      {document.published_version && canPublish &&
        <ActionForm action={changeOfficeDocument.bind(null,junta,document.id,'withdraw',null)} label="Retirar publicación" danger/>}
      {document.archived_at
        ? <ActionForm action={changeOfficeDocument.bind(null,junta,document.id,'restore',null)} label="Recuperar del archivo"/>
        : !document.published_version && <ActionForm action={changeOfficeDocument.bind(null,junta,document.id,'archive',null)} label="Archivar documento"/>}
    </section>}
    <section className="g-surface">
      <div className="g-surface-head"><h2>{archived?'Archivo':'Documentos de Secretaría'} <small>{listing.count??0}</small></h2></div>
      {listing.data?.length ? <div className="g-table-scroll"><table><thead><tr><th scope="col">Documento</th><th scope="col">Categoría</th><th scope="col">Visibilidad</th></tr></thead>
      <tbody>{(listing.data as Doc[]).map(row=><tr key={row.id}><td><Link href={listUrl+'&id='+row.id}>{row.title}</Link></td>
        <td>{row.category}</td><td>{row.archived_at?'Archivado':row.published_version?'Público':'Privado'}</td></tr>)}</tbody></table></div>:
        <p className="g-empty">Sin documentos para estos filtros.</p>}
      <nav className="g-pagination" aria-label="Páginas de documentos">
        {page>1?<Link href={listUrl+'&page='+(page-1)}>Anterior</Link>:<span/>}
        <span>Página {page}</span>
        {(listing.count??0)>offset+20&&<Link href={listUrl+'&page='+(page+1)}>Siguiente</Link>}
      </nav>
    </section>
  </>;
}

function DocumentFields({document}:{document?:Doc}){
  return <div className="g-fields">
    <label>Título<input name="title" minLength={3} maxLength={160} required defaultValue={document?.title}/></label>
    <label>Categoría<input name="category" list="categorias-documentos" required minLength={2} maxLength={70} defaultValue={document?.category}/>
      <datalist id="categorias-documentos"><option value="Actas"/><option value="Oficios"/><option value="Convocatorias"/><option value="Otros"/></datalist>
    </label>
    <label>Adjunto <small>PDF, PNG o JPG, hasta 4 MB</small><input type="file" name="archivo" required accept={officeFileAccept}/></label>
  </div>;
}
