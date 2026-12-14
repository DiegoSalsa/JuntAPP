import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

function legacyCapability(path: string, method: string) {
  if (path.startsWith('/api/mercadopago/connect')) return 'finance.connect';
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return null;
  if (path.endsWith('/board-role') && path.startsWith('/api/members/')) return 'mandates.manage';
  if (path.startsWith('/api/members/') || path.startsWith('/api/registration/applications/')) return 'roster.write';
  if (path === '/api/polls' || path.startsWith('/api/polls/proposals/')) return 'community.moderate';
  if (path === '/api/announcements' || path === '/api/notifications/push') return 'community.publish';
  if (path === '/api/dues/settings' || path === '/api/treasury/mercadopago/sync') return 'finance.manual';
  return null;
}

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({
    request,
  });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({
            request,
          });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // Protected routes - redirect to login if not authenticated
  const protectedPaths = ['/inicio', '/socios', '/tesoreria', '/consultas', '/votaciones', '/comunicaciones', '/mi-pagina', '/registro/pago', '/gestion'];
  const isProtectedRoute = protectedPaths.some(path =>
    request.nextUrl.pathname === path || request.nextUrl.pathname.startsWith(`${path}/`)
  );
  // Public and auth pages must render without waiting for Supabase. This keeps
  // the login screen usable when the auth project is slow or unavailable; the
  // login form reports the auth failure itself and protected pages still use
  // the session check below.
  const capability = legacyCapability(request.nextUrl.pathname, request.method);
  if (!isProtectedRoute && !capability) return supabaseResponse;
  const loginUrl = new URL('/login', request.url);
  if (request.nextUrl.pathname.startsWith('/gestion')) loginUrl.searchParams.set('destino','gestion');

  let user = null;
  try {
    const result = await supabase.auth.getUser();
    if (result.error) {
      if (result.error.name === 'AuthSessionMissingError' || result.error.status === 401 || result.error.status === 403 || result.error.code === 'refresh_token_not_found') {
      return capability ? NextResponse.json({error:'Sesión requerida.'},{status:401}) : NextResponse.redirect(loginUrl);
      }
      console.error('[proxy] Authentication unavailable', { route: request.nextUrl.pathname, code: result.error.code });
      return capability ? NextResponse.json({error:'No pudimos verificar tu acceso.'},{status:503}) : supabaseResponse;
    }
    user = result.data.user;
  } catch (error) {
    console.error('[proxy] Authentication unavailable', { route: request.nextUrl.pathname, error });
    return capability ? NextResponse.json({error:'No pudimos verificar tu acceso.'},{status:503}) : supabaseResponse;
  }

  function redirectWithCookies(destination: string) {
    const url = request.nextUrl.clone();
    url.pathname = destination;
    if (request.nextUrl.pathname.startsWith('/gestion')) url.searchParams.set('destino','gestion');
    const response = NextResponse.redirect(url);
    supabaseResponse.cookies.getAll().forEach((cookie) => response.cookies.set(cookie));
    return response;
  }

  if (capability) {
    if (!user) return NextResponse.json({error:'Sesión requerida.'},{status:401});
    const {data: profile} = await supabase.from('profiles').select('junta_id').eq('id',user.id).eq('membership_status','active').maybeSingle();
    if (!profile) return NextResponse.json({error:'La cuenta requiere un perfil activo en la junta.'},{status:403});
    const {data: allowed} = await supabase.rpc('junta_can',{p_junta:profile.junta_id,p_capability:capability});
    if (allowed!==true) return NextResponse.json({error:'Tu cargo no autoriza esta operación.'},{status:403});
  }
  if (isProtectedRoute && !user) {
    return redirectWithCookies('/login');
  }

  return supabaseResponse;
}
