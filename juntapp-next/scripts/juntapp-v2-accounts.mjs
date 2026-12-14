import { createHash, randomBytes } from 'node:crypto';

export async function createIndependentDemoAccount(admin, {email, password, juntaId, name}) {
  const code = randomBytes(32).toString('base64url');
  const digest = createHash('sha256').update(code).digest('hex');
  const provision = await admin.rpc('prepare_directory_account', {p_email:email, p_digest:digest});
  if (provision.error) return provision;

  return admin.auth.admin.createUser({
    email, password, email_confirm:true,
    user_metadata:{juntapp_provision_code:code},
    app_metadata:{juntapp_account_only:true, juntapp_staff_junta:juntaId, juntapp_staff_name:name},
  });
}
