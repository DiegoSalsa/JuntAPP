import type { Metadata } from 'next';
import LoginForm from '@/components/auth/LoginForm';
import OriginalAuthFrame from '@/components/auth/OriginalAuthFrame';

export const metadata: Metadata = { title: 'Iniciar sesión — JuntAPP' };

export default async function LoginPage({searchParams}:{searchParams:Promise<{destino?:string}>}) {
  const {destino}=await searchParams;
  return <OriginalAuthFrame active="login"><LoginForm destinoGestion={destino==='gestion'} /></OriginalAuthFrame>;
}
