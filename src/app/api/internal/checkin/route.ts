import { NextRequest, NextResponse } from 'next/server';
import { performCheckIn } from '@/services/booking/checkin';
import { safeEqual } from '@/lib/secureCompare';

// Ruta de SERVICIO A SERVICIO: la llama el servicio `checkin` del panel nuevo de operadores
// (nativago-paneles) después de validar el pase QR o el PIN, el operador y la ventana.
// Autenticación: cabecera `x-service-key` = CMS_SERVICE_KEY (≥ 32 caracteres), comparada en
// tiempo constante. Sin la variable configurada la ruta no existe (404): nada queda abierto
// por olvido. No usa cookies; /api/internal/* no pasa por el middleware.

export const runtime = 'nodejs';

const MIN_KEY_LENGTH = 32;

function configuredKey(): string | null {
  const key = process.env.CMS_SERVICE_KEY ?? '';
  return key.length >= MIN_KEY_LENGTH ? key : null;
}

export async function POST(req: NextRequest) {
  const expected = configuredKey();
  if (!expected) return NextResponse.json({ ok: false }, { status: 404 });
  if (!safeEqual(req.headers.get('x-service-key'), expected)) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const bookingCode = typeof body?.bookingCode === 'string' ? body.bookingCode.trim() : '';
  const expectedOperatorId = typeof body?.expectedOperatorId === 'string' ? body.expectedOperatorId.trim() : '';
  const actorUserId = Number.isInteger(body?.actorUserId) ? (body.actorUserId as number) : null;
  if (!bookingCode || !expectedOperatorId || actorUserId === null) {
    return NextResponse.json({ ok: false }, { status: 400 });
  }

  // Escaneo sin señal: el servicio manda la hora en que se leyó (ISO). Si no es creíble, performCheckIn usa la de ahora.
  const scannedAt = typeof body?.scannedAt === 'string' ? Date.parse(body.scannedAt) : null;

  // Cuántas personas del grupo llegaron. Opcional: sin número, todas. Nunca pasa de lo reservado.
  const arrived = Number.isInteger(body?.arrived) && body.arrived > 0 ? (body.arrived as number) : null;

  const result = await performCheckIn({
    bookingCode,
    expectedOperatorId,
    scannedAt,
    arrived,
    // Queda en el historial (BookingEvent) con el usuario real del operario.
    actor: { role: 'PANEL_SERVICE', userId: actorUserId },
  });

  if (result.ok) return NextResponse.json({ ok: true, alreadyCheckedIn: result.alreadyCheckedIn, arrived: result.arrived, guests: result.guests });
  // Otro operador = 404: no se revela que la reserva existe.
  if (result.reason === 'not_found' || result.reason === 'other_operator') {
    return NextResponse.json({ ok: false }, { status: 404 });
  }
  return NextResponse.json(
    { ok: false, reason: result.reason === 'cancelled' ? 'cancelled' : 'window' },
    { status: 409 },
  );
}
