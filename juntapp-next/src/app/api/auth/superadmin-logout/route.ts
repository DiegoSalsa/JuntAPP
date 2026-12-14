import { NextRequest, NextResponse } from 'next/server';
import {
  SUPERADMIN_CHALLENGE_COOKIE,
  SUPERADMIN_SESSION_COOKIE,
  revokeSuperadminSession,
  superadminCookieOptions,
} from '@/lib/superadmin-session';

export async function POST(request: NextRequest) {
  try {
    await revokeSuperadminSession(request.cookies.get(SUPERADMIN_SESSION_COOKIE)?.value);
  } catch (error) {
    console.error('[Superadmin] Falló la revocación de sesión.', error);
    return NextResponse.json({ error: 'No fue posible cerrar la sesión. Intenta nuevamente.' }, { status: 503 });
  }
  const response = NextResponse.json({ message: 'Sesión cerrada.' }, { headers: { 'Cache-Control': 'no-store' } });
  response.cookies.set(SUPERADMIN_SESSION_COOKIE, '', superadminCookieOptions(0));
  response.cookies.set(SUPERADMIN_CHALLENGE_COOKIE, '', superadminCookieOptions(0));
  return response;
}
