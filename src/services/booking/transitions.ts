// Único punto por el que cambia el estado de una reserva. Valida la transición,
// guarda el cambio + el historial (BookingEvent) + los avisos pendientes en una
// sola transacción, y luego intenta enviar los avisos sin bloquear al usuario.

import type { BookingStatus, Prisma } from '@prisma/client';
import prisma from '@/lib/db';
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
      data: { status: to, ...(to === 'CANCELLED' ? { cancelReason: reason } : {}) },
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

// Check-in por QR: registra la asistencia real (checkedInAt) y deja la reserva
// CONFIRMED. Es idempotente: un segundo escaneo no duplica historial ni avisos.
export async function recordCheckIn(params: {
  bookingCode: string;
  actor: Actor;
  /** Cuándo se leyó el QR; sin señal es antes de que llegue aquí. */
  at?: Date;
  offline?: boolean;
}): Promise<{ ok: true; alreadyCheckedIn: boolean } | { ok: false; reason: 'not_found' | 'cancelled' }> {
  const ctx: { notifyId: number | null } = { notifyId: null };

  const outcome = await prisma.$transaction(
    async (tx: Prisma.TransactionClient): Promise<{ ok: true; alreadyCheckedIn: boolean } | { ok: false; reason: 'not_found' | 'cancelled' }> => {
      const booking = await tx.booking.findUnique({
        where: { bookingCode: params.bookingCode },
        select: { id: true, bookingCode: true, status: true, checkedInAt: true, date: true, experience: { select: { durationMinutes: true } } },
      });
      if (!booking) return { ok: false, reason: 'not_found' };
      if (booking.status === 'CANCELLED') return { ok: false, reason: 'cancelled' };
      if (booking.checkedInAt) return { ok: true, alreadyCheckedIn: true };

      // Actualización condicionada: si dos escaneos llegan a la vez (dos operarios, o un
      // reintento al recuperar señal), solo uno la gana; el otro no crea un segundo evento
      // ni un segundo aviso de valoración.
      const updated = await tx.booking.updateMany({
        where: { id: booking.id, checkedInAt: null, status: { not: 'CANCELLED' } },
        data: { status: 'CONFIRMED', checkedInAt: params.at ?? new Date() },
      });
      if (updated.count === 0) return { ok: true, alreadyCheckedIn: true };
      await tx.bookingEvent.create({
        data: {
          bookingId: booking.id,
          bookingCode: booking.bookingCode,
          type: 'CHECKED_IN',
          fromStatus: booking.status,
          toStatus: 'CONFIRMED',
          actorRole: params.actor.role,
          actorUserId: params.actor.userId ?? null,
          reason: params.offline ? `Leído sin señal a las ${(params.at ?? new Date()).toISOString()}; recibido después` : null,
        },
      });
      // Comprobante ya; la valoración, 1 h después de que termina la actividad (antes salía al empezar).
      await enqueueNotifications(tx, booking.id, [
        { event: 'CHECKED_IN', recipientRole: 'GUEST' },
        { event: 'REVIEW_REQUEST', recipientRole: 'GUEST', notBefore: reviewSendAt(booking.date, booking.experience?.durationMinutes ?? 0, new Date()) },
      ]);
      ctx.notifyId = booking.id;
      return { ok: true, alreadyCheckedIn: false };
    },
  );

  if (ctx.notifyId !== null) await flushForBooking(ctx.notifyId);
  return outcome;
}
