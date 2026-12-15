import 'server-only';
import { randomUUID } from 'node:crypto';
import { createAdminClient } from '@/lib/supabase/admin';
import type { createClient } from '@/lib/supabase/server';

const bucket = 'office-private';
export const officeFileAccept = 'application/pdf,image/png,image/jpeg';

export async function stageOfficeFile(client: Awaited<ReturnType<typeof createClient>>, junta: string, section: 'secretaria'|'caja', file: FormDataEntryValue | null) {
  if (!(file instanceof File) || !file.size || file.size > 4_194_304) throw new Error('Selecciona un archivo de hasta 4 MB.');
  const data = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const pdf = new TextDecoder().decode(data.subarray(0, 5)) === '%PDF-';
  const png = [137,80,78,71,13,10,26,10].every((value,index) => data[index]===value);
  const jpg = data[0]===255 && data[1]===216 && data[2]===255;
  if (!pdf && !png && !jpg) throw new Error('Adjunta un PDF, PNG o JPG.');
  const [suffix,type] = pdf ? ['pdf','application/pdf'] : png ? ['png','image/png'] : ['jpg','image/jpeg'];
  const storagePath = junta + '/' + section + '/' + randomUUID() + '.' + suffix;
  const uploaded = await client.storage.from(bucket).upload(storagePath,file,{ contentType:type });
  if (uploaded.error) throw new Error('No se pudo cargar el archivo de forma privada.');
  return { storagePath, name: file.name.replace(/[\x00-\x1f\x7f]/g,'').trim().slice(0,160) || 'Adjunto.'+suffix };
}

export async function discardStagedOfficeFile(path: string) {
  await createAdminClient().storage.from(bucket).remove([path]);
}

export async function downloadOfficeFile(path: string, name: string) {
  const { data, error } = await createAdminClient().storage.from(bucket).download(path);
  if (!data || error) return new Response(null, { status: 404, headers: { 'cache-control':'private, no-store' } });
  return new Response(data, { headers: {
    'content-type':'application/octet-stream',
    'content-disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(name).replace(/[!'()*]/g,x=>'%'+x.charCodeAt(0).toString(16)),
    'content-security-policy':"default-src 'none'; sandbox", 'x-content-type-options':'nosniff',
    'cache-control':'private, no-store', 'referrer-policy':'no-referrer',
  } });
}
