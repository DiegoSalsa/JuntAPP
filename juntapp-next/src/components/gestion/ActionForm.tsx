'use client';

import { useActionState } from 'react';
import type { ReactNode } from 'react';
import type { Result } from '@/app/(gestion)/gestion/[junta]/actions';

export default function ActionForm({ action, label, children, danger=false }: {
  action: (state: Result, form: FormData) => Promise<Result>;
  label: string; children?: ReactNode; danger?: boolean;
}) {
  const [state,submit,pending]=useActionState(action,{});
  return <form action={submit} className="g-form">
    {children}
    <button type="submit" className={danger ? 'g-button g-danger' : 'g-button'} disabled={pending}>{pending ? 'Guardando…' : label}</button>
    {state.error && <p className="g-alert" role="alert">{state.error}</p>}
    {state.message && <p role="status" className="g-success">{state.message} {state.href && <a href={state.href}>Abrir ficha</a>}</p>}
  </form>;
}
