import type { NextConfig } from "next";

const productionDatabaseHost = 'iilheaxyeniewpuwmkrt.supabase.co';
const databaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
if (process.env.VERCEL_ENV === 'preview' && databaseUrl && new URL(databaseUrl).hostname === productionDatabaseHost) {
  throw new Error('Configura un proyecto Supabase aislado para los despliegues Preview.');
}

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  turbopack: {
    root: process.cwd(),
  },
};

export default nextConfig;
