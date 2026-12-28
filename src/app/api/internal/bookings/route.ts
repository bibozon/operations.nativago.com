import { NextRequest, NextResponse } from 'next/server';
import { safeEqual } from '@/lib/secureCompare';
import { delayDeparture } from '@/services/booking/departure';
import { decideBooking } from '@/services/booking/operatorDecision';
import { isPrecheckResult, recordPrecheck } from '@/services/booking/precheck';

// Ruta de SERVICIO A SERVICIO: el servicio `checkin` del panel (el único que escribe reservas) pide confirmar o cancelar.
// El panel ya comprobó la sesión y el permiso (`booking.changeStatus`); el CMS comprueba que la reserva sea de ese
// operador, aplica la regla y es el único que escribe. Clave: `x-service-key` = CMS_SERVICE_KEY, la misma del check-in
// (mismo servicio que llama). Sin la variable la ruta no existe (404).
//   POST { bookingCode, expectedOperatorId, actorUserId, action: 'confirm' | 'cancel', cancelCode?, reason? }
//   POST { bookingCode, expectedOperatorId, actorUserId, action: 'precheck', result: 'CLEARED' | 'NEEDS_DOCTOR', clearedGuests? }
//   POST { bookingCode, expectedOperatorId, actorUserId, action: 'delay', minutes }  → atrasa la salida completa de esa reserva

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
  if (!bookingCode || !expectedOperatorId || !Number.isInteger(body?.actorUserId) || !['confirm', 'cancel', 'precheck', 'delay'].includes(action)) {
    return reply(400, { ok: false, reason: 'invalid' });
  }
  if (action === 'precheck') {
    if (!isPrecheckResult(body?.result)) return reply(400, { ok: false, reason: 'invalid' });
    const done = await recordPrecheck({ bookingCode, expectedOperatorId, actorUserId: body!.actorUserId as number, result: body!.result, clearedGuests: typeof body?.clearedGuests === 'number' ? body.clearedGuests : null });
    return done.ok ? reply(200, done) : reply(done.reason === 'not_found' ? 404 : 409, done);
  }
  if (action === 'delay') {
    const done = await delayDeparture({ bookingCode, expectedOperatorId, actorUserId: body!.actorUserId as number, minutes: Number(body?.minutes) });
    return done.ok ? reply(200, done) : reply(done.reason === 'not_found' ? 404 : done.reason === 'invalid_delay' ? 400 : 409, done);
  }
  const r = await decideBooking({ bookingCode, expectedOperatorId, action: action as 'confirm' | 'cancel', cancelCode: text('cancelCode'), reason: text('reason'), actorUserId: body!.actorUserId as number });
  if (r.ok) return reply(200, r);
  return reply(r.reason === 'not_found' ? 404 : r.reason === 'reason_required' ? 400 : 409, r);
}
