import type { NextConfig } from "next";

const productionDatabaseHost = 'iilheaxyeniewpuwmkrt.supabase.co';
const databaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
if (process.env.VERCEL_ENV === 'preview' && databaseUrl && new URL(databaseUrl).hostname === productionDatabaseHost) {
  throw new Error('Configura un proyecto Supabase aislado para los despliegues Preview.');
}

if (process.env.JUNTAPP_LOCAL_ONLY === '1' && (!databaseUrl || !['127.0.0.1','localhost','[::1]'].includes(new URL(databaseUrl).hostname))) {
  throw new Error('El entorno local de JuntAPP requiere Supabase en loopback.');
}

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  experimental: { serverActions: { bodySizeLimit: "5mb" } },
  turbopack: {
    root: process.cwd(),
  },
};

export default nextConfig;
