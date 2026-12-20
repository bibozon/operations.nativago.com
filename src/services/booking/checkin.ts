// Única implementación del check-in (asistencia real). La usan la ruta del panel del CMS
// (/api/checkin, con cookie) y la ruta de servicio (/api/internal/checkin, con clave de
// servicio) que llama el panel nuevo de operadores. Si cambia una regla, cambia aquí.

import prisma from '@/lib/db';
import { recordCheckIn, type Actor } from './transitions';

// Desde 2 horas antes del inicio: el check-in es la señal real de asistencia (cuenta para
// la comisión y para las 100 reservas), no puede marcarse semanas antes.
export const CHECKIN_EARLY_MS = 2 * 60 * 60 * 1000;
// Hasta 2 horas después del inicio de la actividad.
export const CHECKIN_WINDOW_MS = 2 * 60 * 60 * 1000;

export type PerformCheckInResult =
  | { ok: true; alreadyCheckedIn: boolean; title: string }
  | { ok: false; reason: 'not_found' | 'cancelled' | 'too_early' | 'expired' | 'other_operator' };

export async function performCheckIn(params: {
  bookingCode: string;
  actor: Actor;
  /** Si se indica, la reserva debe pertenecer a este operador (null = cualquiera, p. ej. staff). */
  expectedOperatorId?: string | null;
  now?: number;
}): Promise<PerformCheckInResult> {
  const now = params.now ?? Date.now();
  const booking = await prisma.booking.findUnique({
    where: { bookingCode: params.bookingCode },
    include: {
      experience: {
        select: {
          title: true,
          operatorId: true,
          operator: { select: { isPioneer: true, firstActivatedBookingDate: true } },
        },
      },
    },
  });

  if (!booking) return { ok: false, reason: 'not_found' };
  if (params.expectedOperatorId && booking.experience.operatorId !== params.expectedOperatorId) {
    return { ok: false, reason: 'other_operator' };
  }
  if (booking.status === 'CANCELLED') return { ok: false, reason: 'cancelled' };
  if (now < booking.date.getTime() - CHECKIN_EARLY_MS) return { ok: false, reason: 'too_early' };
  if (now > booking.date.getTime() + CHECKIN_WINDOW_MS) return { ok: false, reason: 'expired' };

  const checkIn = await recordCheckIn({ bookingCode: params.bookingCode, actor: params.actor });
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

  return { ok: true, alreadyCheckedIn: checkIn.alreadyCheckedIn, title: booking.experience.title };
}
