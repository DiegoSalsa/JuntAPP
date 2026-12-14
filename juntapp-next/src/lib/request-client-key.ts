import { isIP } from 'node:net';

/**
 * Returns the platform-normalized client address used for abuse controls.
 * Do not trust the user-controlled X-Forwarded-For chain directly.
 */
export function requestClientKey(request: Request): string {
  const headers = process.env.VERCEL === '1'
    ? ['x-vercel-forwarded-for', 'x-real-ip']
    : ['x-real-ip', 'cf-connecting-ip', 'true-client-ip'];
  for (const header of headers) {
    const address = request.headers.get(header)?.trim();
    if (address && isIP(address)) return address;
  }
  return 'unknown-client';
}
