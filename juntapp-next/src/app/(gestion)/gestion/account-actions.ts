'use server';

import { createClient } from '@/lib/supabase/server';
import type { Result } from './[junta]/actions';

export async function claimDirectoryAccount(_state: Result, form: FormData): Promise<Result> {
  const slug = String(form.get('slug') ?? '').trim().toLowerCase();
  if (!/^[a-z0-9-]{1,100}$/.test(slug)) return {error:'Ingresa el identificador de la junta que aparece en su enlace.'};

  const {data, error} = await (await createClient()).rpc('directory_claim_account', {p_slug:slug});
  if (error || !data) return {error:'No encontramos una inscripción activa sin vincular con tu correo verificado. Revisa el enlace y consulta con Secretaría.'};
  return {message:'Tu cuenta está vinculada a la inscripción de esta junta.'};
}
