// Única implementación del check-in (asistencia real). La usan la ruta del panel del CMS
// (/api/checkin, con cookie) y la ruta de servicio (/api/internal/checkin, con clave de
// servicio) que llama el panel nuevo de operadores. Si cambia una regla, cambia aquí.

import prisma from '@/lib/db';
import { precheckView } from '@/lib/precheck';
import { startOf } from './startTime';
import { recordCheckIn, type Actor } from './transitions';
import { CHECKIN_EARLY_MS, CHECKIN_LATE_MS, scanTime } from './window';

export type PerformCheckInResult =
  | { ok: true; alreadyCheckedIn: boolean; title: string; arrived: number; guests: number }
  | { ok: false; reason: 'not_found' | 'cancelled' | 'too_early' | 'expired' | 'other_operator' };

export async function performCheckIn(params: {
  bookingCode: string;
  actor: Actor;
  /** Si se indica, la reserva debe pertenecer a este operador (null = cualquiera, p. ej. staff). */
  expectedOperatorId?: string | null;
  now?: number;
  /** Escaneo hecho sin señal: cuándo se leyó el QR (ms). */
  scannedAt?: number | null;
  /** Cuántas personas del grupo llegaron; sin número, todas. */
  arrived?: number | null;
}): Promise<PerformCheckInResult> {
  const received = params.now ?? Date.now();
  const now = scanTime(params.scannedAt, received);
  const booking = await prisma.booking.findUnique({
    where: { bookingCode: params.bookingCode },
    include: {
      experience: {
        select: {
          title: true,
          operatorId: true,
          precheckRequired: true,
          operator: { select: { isPioneer: true, firstActivatedBookingDate: true } },
        },
      },
      precheck: { select: { result: true, clearedGuests: true } },
    },
  });

  if (!booking) return { ok: false, reason: 'not_found' };
  if (params.expectedOperatorId && booking.experience.operatorId !== params.expectedOperatorId) {
    return { ok: false, reason: 'other_operator' };
  }
  if (booking.status === 'CANCELLED') return { ok: false, reason: 'cancelled' };
  if (now < booking.date.getTime() - CHECKIN_EARLY_MS) return { ok: false, reason: 'too_early' };
  // «Saída atrasada»: abre como siempre (quien ya está en el muelle entra) y cierra con la hora nueva.
  const { start } = await startOf(booking);
  if (now > start.getTime() + CHECKIN_LATE_MS) return { ok: false, reason: 'expired' };

  // No bloquea: la decisión final es del instructor, en persona. Pero queda escrito que faltaba el visto bueno.
  const precheck = precheckView(booking);
  const note = precheck && precheck.status !== 'cleared' && precheck.status !== 'declared' ? 'Sin visto bueno del contacto previo' : null;

  const checkIn = await recordCheckIn({ bookingCode: params.bookingCode, note, actor: params.actor, arrived: params.arrived, startsAt: start, at: new Date(now), offline: now !== received });
  if (!checkIn.ok) return { ok: false, reason: checkIn.reason };

  // Primera reserva con check-in confirmado de un operador pionero: queda registrada como
  // su fecha de activación para el piloto. updateMany con condición: no se pisa si otro
  // check-in simultáneo ya la puso.
  const op = booking.experience.operator;
  if (op.isPioneer && !op.firstActivatedBookingDate) {
    await prisma.operator.updateMany({
      where: { id: booking.experience.operatorId, firstActivatedBookingDate: null },
      data: { firstActivatedBookingDate: new Date() },
    });
  }

  return { ok: true, alreadyCheckedIn: checkIn.alreadyCheckedIn, title: booking.experience.title, arrived: checkIn.arrived, guests: checkIn.guests };
}
