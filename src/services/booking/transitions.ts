// Único punto por el que cambia el estado de una reserva. Valida la transición,
// guarda el cambio + el historial (BookingEvent) + los avisos pendientes en una
// sola transacción, y luego intenta enviar los avisos sin bloquear al usuario.

import type { BookingStatus, Prisma } from '@prisma/client';
import prisma from '@/lib/db';
import { arrivedOf, clampArrived } from '@/lib/arrivals';
import { cancelledByOf } from './cancelReasons';
import { enqueueNotifications, flushForBooking, type OutboxItem } from '@/services/notifications/outbox';

export interface Actor {
  role: string; // SUPERADMIN | SUPPORT | OPERATOR_AGENCY | OPERATOR_FREELANCE | CUSTOMER | SYSTEM | PANEL_SERVICE
  userId?: number | null;
}

// CANCELLED es terminal: reactivar una reserva saltaría el control de cupo.
const ALLOWED: Record<BookingStatus, BookingStatus[]> = {
  PENDING: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['PENDING', 'CANCELLED'],
  CANCELLED: [],
};

/**
 * Estado con el que nace una reserva. Con horarios publicados se confirma al instante: la salida existe y los lugares se
 * comprobaron en la misma transacción. Sin horarios (hora libre) o con anticipo por pagar, espera al operador.
 */
export function initialStatus(departure: 'published' | 'free' | 'none', deposit: number): 'CONFIRMED' | 'PENDING' {
  return departure === 'published' && deposit <= 0 ? 'CONFIRMED' : 'PENDING';
}

export function canTransition(from: BookingStatus, to: BookingStatus): boolean {
  return ALLOWED[from].includes(to);
}

const OPERATOR_ROLES = new Set(['OPERATOR_AGENCY', 'OPERATOR_FREELANCE']);

export function notificationsForStatusChange(to: BookingStatus, actor: Actor): OutboxItem[] {
  if (to === 'CONFIRMED') return [{ event: 'BOOKING_CONFIRMED', recipientRole: 'GUEST' }];
  if (to === 'CANCELLED') {
    const items: OutboxItem[] = [{ event: 'BOOKING_CANCELLED', recipientRole: 'GUEST' }];
    // Si cancela el propio operador no hace falta avisarle a él mismo.
    if (!OPERATOR_ROLES.has(actor.role)) items.push({ event: 'BOOKING_CANCELLED', recipientRole: 'OPERATOR' });
    return items;
  }
  return [];
}

export type ChangeResult =
  | { ok: true; changed: boolean }
  | { ok: false; reason: 'not_found' | 'invalid_transition' };

export async function changeBookingStatus(params: {
  bookingId?: number;
  bookingCode?: string;
  to: BookingStatus;
  actor: Actor;
  reason?: string | null;
  /** Motivo de la lista cerrada (cancelReasons.ts), al cancelar. */
  cancelCode?: string | null;
  /** Si el check-in llega antes, no se cambia nada (la persona ya vino). */
  onlyWithoutCheckIn?: boolean;
}): Promise<ChangeResult> {
  const { to, actor } = params;
  const reason = params.reason?.trim().slice(0, 300) || null;
  const ctx: { notifyId: number | null } = { notifyId: null };

  const outcome = await prisma.$transaction(async (tx): Promise<ChangeResult> => {
    const booking = await tx.booking.findUnique({
      where: params.bookingId !== undefined ? { id: params.bookingId } : { bookingCode: params.bookingCode ?? '' },
      select: { id: true, bookingCode: true, status: true },
    });
    if (!booking) return { ok: false, reason: 'not_found' };
    if (booking.status === to) return { ok: true, changed: false };
    if (!canTransition(booking.status, to)) return { ok: false, reason: 'invalid_transition' };

    // Condicionada al estado leído: si otro cambio (o el check-in) llega a la vez, solo uno gana.
    const updated = await tx.booking.updateMany({
      where: { id: booking.id, status: booking.status, ...(params.onlyWithoutCheckIn ? { checkedInAt: null } : {}) },
      data: { status: to, ...(to === 'CANCELLED' ? { cancelReason: reason, cancelCode: params.cancelCode ?? null, cancelledBy: cancelledByOf(actor.role), cancelledAt: new Date() } : {}) },
    });
    if (updated.count === 0) return { ok: false, reason: 'invalid_transition' };
    await tx.bookingEvent.create({
      data: {
        bookingId: booking.id,
        bookingCode: booking.bookingCode,
        type: 'STATUS_CHANGED',
        fromStatus: booking.status,
        toStatus: to,
        actorRole: actor.role,
        actorUserId: actor.userId ?? null,
        reason,
      },
    });
    await enqueueNotifications(tx, booking.id, notificationsForStatusChange(to, actor));
    ctx.notifyId = booking.id;
    return { ok: true, changed: true };
  });

  if (ctx.notifyId !== null) await flushForBooking(ctx.notifyId);
  return outcome;
}

/** Fin de la actividad + 1 h, entre ahora y ahora + 24 h (la cola descarta avisos de más de 48 h). */
export function reviewSendAt(start: Date, durationMinutes: number, now: Date): Date {
  const t = new Date(start).getTime() + (durationMinutes + 60) * 60_000;
  return new Date(Math.min(Math.max(t, now.getTime()), now.getTime() + 24 * 3_600_000));
}

export type RecordCheckInResult =
  | { ok: true; alreadyCheckedIn: boolean; arrived: number; guests: number }
  | { ok: false; reason: 'not_found' | 'cancelled' };

// Check-in por QR: registra la asistencia real (checkedInAt) y cuántas personas llegaron, y deja la reserva CONFIRMED.
// Es idempotente: un segundo escaneo no duplica historial ni avisos. Si llega alguien más del grupo, el número sube
// (nunca baja: un escaneo guardado sin señal puede entrar tarde y no debe borrar a nadie).
export async function recordCheckIn(params: {
  bookingCode: string;
  actor: Actor;
  /** Cuándo se leyó el QR; sin señal es antes de que llegue aquí. */
  at?: Date;
  offline?: boolean;
  /** Personas presentes en total; sin número, todas. */
  arrived?: number | null;
  /** Hora real de salida, si se atrasó: la valoración se pide después del fin real. */
  startsAt?: Date;
  /** Se añade al historial (p. ej. «sin contacto previo registrado»). */
  note?: string | null;
}): Promise<RecordCheckInResult> {
  const ctx: { notifyId: number | null } = { notifyId: null };

  const outcome = await prisma.$transaction(async (tx: Prisma.TransactionClient): Promise<RecordCheckInResult> => {
    const read = () => tx.booking.findUnique({
      where: { bookingCode: params.bookingCode },
      select: { id: true, bookingCode: true, status: true, checkedInAt: true, guests: true, guestsArrived: true, date: true, experience: { select: { durationMinutes: true } } },
    });
    let booking = await read();
    if (!booking) return { ok: false, reason: 'not_found' };
    if (booking.status === 'CANCELLED') return { ok: false, reason: 'cancelled' };
    const { guests } = booking;
    const wanted = clampArrived(params.arrived, guests);
    const event = (fromStatus: BookingStatus, note: string | null) => tx.bookingEvent.create({
      data: {
        bookingId: booking!.id,
        bookingCode: booking!.bookingCode,
        type: 'CHECKED_IN',
        fromStatus,
        toStatus: 'CONFIRMED',
        actorRole: params.actor.role,
        actorUserId: params.actor.userId ?? null,
        reason: [note, params.note, params.offline ? `Leído sin señal a las ${(params.at ?? new Date()).toISOString()}; recibido después` : null].filter(Boolean).join('. ') || null,
      },
    });

    if (!booking.checkedInAt) {
      // Condicionada: si dos escaneos llegan a la vez (dos operarios, o un reintento al recuperar señal), solo uno la
      // gana; el otro sigue abajo como un segundo escaneo.
      const updated = await tx.booking.updateMany({
        where: { id: booking.id, checkedInAt: null, status: { not: 'CANCELLED' } },
        data: { status: 'CONFIRMED', checkedInAt: params.at ?? new Date(), guestsArrived: wanted },
      });
      if (updated.count > 0) {
        await event(booking.status, wanted < guests ? `Llegaron ${wanted} de ${guests}` : null);
        // Comprobante ya; la valoración, 1 h después de que termina la actividad (antes salía al empezar).
        await enqueueNotifications(tx, booking.id, [
          { event: 'CHECKED_IN', recipientRole: 'GUEST' },
          { event: 'REVIEW_REQUEST', recipientRole: 'GUEST', notBefore: reviewSendAt(params.startsAt ?? booking.date, booking.experience?.durationMinutes ?? 0, new Date()) },
        ]);
        ctx.notifyId = booking.id;
        return { ok: true, alreadyCheckedIn: false, arrived: wanted, guests };
      }
      booking = await read();
      if (!booking) return { ok: false, reason: 'not_found' };
      if (booking.status === 'CANCELLED') return { ok: false, reason: 'cancelled' };
    }

    // Ya tenía check-in: solo cambia algo si ahora hay más personas (condicionado al número leído).
    const before = arrivedOf(booking);
    if (typeof params.arrived !== 'number' || wanted <= before) return { ok: true, alreadyCheckedIn: true, arrived: before, guests };
    const more = await tx.booking.updateMany({
      where: { id: booking.id, guestsArrived: { lt: wanted }, status: { not: 'CANCELLED' } },
      data: { guestsArrived: wanted },
    });
    if (more.count === 0) return { ok: true, alreadyCheckedIn: true, arrived: before, guests };
    await event(booking.status, `Llegaron ${wanted} de ${guests} (antes ${before})`);
    // Comprobante nuevo: el viajero ve siempre el número por el que le cobran.
    await enqueueNotifications(tx, booking.id, [{ event: 'CHECKED_IN', recipientRole: 'GUEST', version: String(wanted) }]);
    ctx.notifyId = booking.id;
    return { ok: true, alreadyCheckedIn: false, arrived: wanted, guests };
  });

  if (ctx.notifyId !== null) await flushForBooking(ctx.notifyId);
  return outcome;
}
