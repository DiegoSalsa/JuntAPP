import BrandLogo from '@/components/brand/BrandLogo';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { loadMandates, positions } from '@/lib/junta-v2';
import ActionForm from '@/components/gestion/ActionForm';
import { claimDirectoryAccount } from './account-actions';

export default async function GestionIndex() {
  const mandates = await loadMandates();
  if (mandates.length === 1) redirect('/gestion/'+mandates[0].junta_id);
  return <main className="g-chooser"><BrandLogo className="g-chooser-logo" />
    <h1>Panel de directiva</h1>
    {mandates.length===0 ? <p>Esta cuenta aún no tiene un cargo vigente. Solicita acceso a la Presidencia de tu junta.</p> :
      <ul>{mandates.map(m=><li key={m.junta_id}><Link href={'/gestion/'+m.junta_id}>{m.name} · {positions[m.position as keyof typeof positions]}</Link></li>)}</ul>}
    <section className="g-surface g-record">
      <div className="g-surface-head"><h2>Vincular mi inscripción</h2></div>
      <p>Usa el mismo correo verificado que registró Secretaría e ingresa el identificador que aparece al final del enlace del portal de la junta.</p>
      <ActionForm action={claimDirectoryAccount} label="Vincular cuenta">
        <label>Identificador de la junta<input name="slug" required maxLength={100} placeholder="mirador-demo" /></label>
      </ActionForm>
    </section>
    <Link href="/inicio">Volver a JuntAPP</Link>
  </main>;
}
