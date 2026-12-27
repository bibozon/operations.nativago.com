import { NextRequest, NextResponse } from 'next/server';
import { safeEqual } from '@/lib/secureCompare';
import { decideBooking } from '@/services/booking/operatorDecision';

// Ruta de SERVICIO A SERVICIO: el servicio `checkin` del panel (el único que escribe reservas) pide confirmar o cancelar.
// El panel ya comprobó la sesión y el permiso (`booking.changeStatus`); el CMS comprueba que la reserva sea de ese
// operador, aplica la regla y es el único que escribe. Clave: `x-service-key` = CMS_SERVICE_KEY, la misma del check-in
// (mismo servicio que llama). Sin la variable la ruta no existe (404).
//   POST { bookingCode, expectedOperatorId, actorUserId, action: 'confirm' | 'cancel', cancelCode?, reason? }

export const runtime = 'nodejs';
const MIN_KEY_LENGTH = 32;
const reply = (status: number, body: unknown) => NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } });

export async function POST(req: NextRequest) {
  const key = process.env.CMS_SERVICE_KEY ?? '';
  if (key.length < MIN_KEY_LENGTH) return reply(404, { ok: false });
  if (!safeEqual(req.headers.get('x-service-key'), key)) return reply(401, { ok: false });

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const text = (k: string) => (typeof body?.[k] === 'string' ? (body[k] as string).trim() : '');
  const action = text('action');
  const bookingCode = text('bookingCode');
  const expectedOperatorId = text('expectedOperatorId');
  if (!bookingCode || !expectedOperatorId || !Number.isInteger(body?.actorUserId) || (action !== 'confirm' && action !== 'cancel')) {
    return reply(400, { ok: false, reason: 'invalid' });
  }
  const r = await decideBooking({ bookingCode, expectedOperatorId, action, cancelCode: text('cancelCode'), reason: text('reason'), actorUserId: body!.actorUserId as number });
  if (r.ok) return reply(200, r);
  return reply(r.reason === 'not_found' ? 404 : r.reason === 'reason_required' ? 400 : 409, r);
}
