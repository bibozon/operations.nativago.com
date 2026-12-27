// Confirmar o cancelar una reserva por parte del operador (o del equipo NativaGo). Única implementación de la regla:
// la usan la ruta de servicio (/api/internal/bookings, panel nuevo) y las pantallas del CMS.
import prisma from '@/lib/db';
import { changeBookingStatus } from './transitions';

export type BookingAction = 'confirm' | 'cancel';
/** El operador puede cancelar hasta 2 h después de la hora: el barco que espera y al final no sale por el mar. */
export const DECISION_LATE_MS = 2 * 60 * 60 * 1000;
export const REASON_MIN = 4;
export const REASON_MAX = 300;

export type DecisionResult =
  | { ok: true; changed: boolean; status: 'CONFIRMED' | 'CANCELLED' }
  | { ok: false; reason: 'not_found' | 'cancelled' | 'checked_in' | 'past' | 'reason_required' };

/**
 * - Cancelar exige un motivo: el viajero lo recibe por correo y queda en el historial.
 * - Con check-in hecho no se cancela: la persona ya vino (cuenta para ventas y comisión).
 * - Pasadas 2 h de la hora reservada ya no se cambia nada (el check-in cierra antes: checkin.ts).
 */
export async function decideBooking(p: {
  bookingCode: string; expectedOperatorId: string; action: BookingAction; reason?: string | null; actorUserId: number; now?: number;
}): Promise<DecisionResult> {
  const reason = (p.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, REASON_MAX);
  const booking = await prisma.booking.findUnique({
    where: { bookingCode: p.bookingCode },
    select: { status: true, date: true, checkedInAt: true, experience: { select: { operatorId: true } } },
  });
  if (!booking || booking.experience.operatorId !== p.expectedOperatorId) return { ok: false, reason: 'not_found' };
  const to = p.action === 'confirm' ? 'CONFIRMED' as const : 'CANCELLED' as const;
  if (booking.status === 'CANCELLED') return to === 'CANCELLED' ? { ok: true, changed: false, status: to } : { ok: false, reason: 'cancelled' };
  if (booking.checkedInAt) return { ok: false, reason: 'checked_in' };
  if ((p.now ?? Date.now()) > new Date(booking.date).getTime() + DECISION_LATE_MS) return { ok: false, reason: 'past' };
  if (to === 'CANCELLED' && reason.length < REASON_MIN) return { ok: false, reason: 'reason_required' };

  // El rol sale de la base, no de quien llama: decide si además se avisa al operador (lo canceló NativaGo, no él).
  const user = await prisma.user.findUnique({ where: { id: p.actorUserId }, select: { role: true } });
  const done = await changeBookingStatus({
    bookingCode: p.bookingCode,
    to,
    actor: { role: user?.role ?? 'PANEL_SERVICE', userId: p.actorUserId },
    reason: to === 'CANCELLED' ? reason : null,
    onlyWithoutCheckIn: true,
  });
  if (done.ok) return { ok: true, changed: done.changed, status: to };
  if (done.reason === 'not_found') return { ok: false, reason: 'not_found' };
  // Cambió mientras se decidía (check-in o cancelación al mismo tiempo): se responde con lo que hay ahora.
  const now = await prisma.booking.findUnique({ where: { bookingCode: p.bookingCode }, select: { status: true, checkedInAt: true } });
  return { ok: false, reason: now?.checkedInAt ? 'checked_in' : 'cancelled' };
}

/** ¿Quién decide sobre una reserva en las pantallas del CMS? El equipo NativaGo o el gerente de ese operador; el operário, no. */
export async function mayDecideBooking(auth: { role: string; userId: number; operatorId?: string | null }, operatorId: string): Promise<boolean> {
  if (auth.role === 'SUPERADMIN' || auth.role === 'SUPPORT') return true;
  if (!auth.operatorId || auth.operatorId !== operatorId) return false;
  const member = await prisma.operatorMember.findUnique({ where: { operatorId_userId: { operatorId, userId: auth.userId } }, select: { role: true } });
  return member ? member.role === 'ADMIN' : auth.role === 'OPERATOR_FREELANCE';
}
