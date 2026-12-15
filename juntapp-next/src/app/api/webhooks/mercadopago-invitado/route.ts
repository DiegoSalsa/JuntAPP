import { createHmac, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { guestSandboxConfig, acceptGuestSandboxNotification } from '@/lib/guest-mp';
import { providerPaymentId } from '@/lib/guest-mp-contract';

export async function POST(request: Request) {
  const config = guestSandboxConfig();
  if (!config) return NextResponse.json({ error: 'Integración no disponible.' }, { status: 404 });
  const query = new URL(request.url).searchParams;
  const payment = providerPaymentId.safeParse(query.get('data.id'));
  const requestId = request.headers.get('x-request-id');
  const fields = Object.fromEntries((request.headers.get('x-signature') ?? '').split(',').map((part) => part.trim().split('=')));
  const time = Number(fields.ts);
  const timestamp = fields.ts?.length === 10 ? time * 1_000 : time;
  if (!payment.success || !requestId || requestId.length > 128 || !/^\d{10}(?:\d{3})?$/.test(fields.ts ?? '') ||
    !/^[0-9a-f]{64}$/i.test(fields.v1 ?? '') || Math.abs(Date.now() - timestamp) > 20 * 60_000) {
    return NextResponse.json({ error: 'Notificación no válida.' }, { status: 401 });
  }
  const manifest = 'id:' + payment.data + ';request-id:' + requestId + ';ts:' + fields.ts + ';';
  const expected = createHmac('sha256', config.secret).update(manifest).digest();
  if (!timingSafeEqual(expected, Buffer.from(fields.v1, 'hex'))) {
    return NextResponse.json({ error: 'Notificación no válida.' }, { status: 401 });
  }
  const body = await request.json().catch(() => null);
  if (body?.type !== 'payment' || body?.live_mode !== false ||
      (body.data?.id != null && String(body.data.id) !== payment.data)) return NextResponse.json({ received: true });
  try {
    await acceptGuestSandboxNotification(config, payment.data);
    return NextResponse.json({ received: true });
  } catch {
    return NextResponse.json({ error: 'No pudimos verificar el pago.' }, { status: 503 });
  }
}
