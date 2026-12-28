// «Saída atrasada»: el operador mueve la hora de una salida (marea, clima) y el check-in, la cancelación y los avisos usan la
// hora nueva. La reserva conserva su fecha original (`Booking.date`): la hora nueva vive en `AvailabilitySlot.delayedTo`, una
// sola vez para todos los viajeros de esa salida. Solo existe en actividades con horarios publicados.
import prisma from '@/lib/db';
import { localTimeIn, safeTimeZone } from '@/lib/dayWindow';
import { enqueueNotifications, flushForBookings } from '@/services/notifications/outbox';
import { departureOf, MINUTE } from './startTime';
import { CHECKIN_LATE_MS } from './window';

/** Tope del atraso. Más que esto ya es otra salida: se cancela con motivo y el viajero elige. */
export const MAX_DELAY_MINUTES = 240;
/** Se puede avisar desde 24 h antes de la hora original. */
export const DELAY_AHEAD_MS = 24 * 3_600_000;

export type DelayResult =
  | { ok: true; changed: boolean; delayedTo: Date; notified: number }
  | { ok: false; reason: 'not_found' | 'no_departure' | 'invalid_delay' | 'delay_too_early' | 'past' };

/**
 * Atrasa la salida de una reserva `minutes` minutos contados desde la hora ORIGINAL. Solo hacia adelante: quien ya leyó
 * «sale a las 10:00» no puede encontrarse con que salió a las 9:30. Repetir el mismo valor no cambia ni avisa nada.
 */
export async function delayDeparture(p: { bookingCode: string; expectedOperatorId: string; actorUserId: number; minutes: number; now?: number }): Promise<DelayResult> {
  const booking = await prisma.booking.findUnique({
    where: { bookingCode: p.bookingCode },
    select: { date: true, experienceId: true, experience: { select: { operatorId: true, country: { select: { timezone: { select: { ianaName: true } } } } } } },
  });
  if (!booking || booking.experience.operatorId !== p.expectedOperatorId) return { ok: false, reason: 'not_found' };
  if (!Number.isInteger(p.minutes) || p.minutes < 5 || p.minutes > MAX_DELAY_MINUTES || p.minutes % 5) return { ok: false, reason: 'invalid_delay' };
  const slot = await departureOf(prisma, booking.experienceId, booking.date);
  if (!slot) return { ok: false, reason: 'no_departure' };

  const now = p.now ?? Date.now();
  const original = new Date(slot.startTime).getTime();
  const current = slot.delayedTo ? new Date(slot.delayedTo) : null;
  const to = new Date(original + p.minutes * MINUTE);
  if (current && +current === +to) return { ok: true, changed: false, delayedTo: to, notified: 0 };
  if (now < original - DELAY_AHEAD_MS) return { ok: false, reason: 'delay_too_early' };
  // Con el check-in ya cerrado los viajeros recibieron «fechado»: no se reabre.
  if (now > (current ? +current : original) + CHECKIN_LATE_MS) return { ok: false, reason: 'past' };
  if ((current && to < current) || +to <= now) return { ok: false, reason: 'invalid_delay' };

  const user = await prisma.user.findUnique({ where: { id: p.actorUserId }, select: { role: true } });
  const from = new Date(Math.floor(original / MINUTE) * MINUTE);
  const zone = safeTimeZone(booking.experience.country?.timezone?.ianaName);
  const ids = await prisma.$transaction(async (tx) => {
    // Condicionada a lo leído: si dos personas la mueven a la vez, solo una gana.
    const moved = await tx.availabilitySlot.updateMany({ where: { id: slot.id, delayedTo: slot.delayedTo }, data: { delayedTo: to } });
    if (moved.count === 0) return null;
    const travellers = await tx.booking.findMany({
      where: { experienceId: booking.experienceId, date: { gte: from, lt: new Date(from.getTime() + MINUTE) }, status: { not: 'CANCELLED' } },
      select: { id: true, bookingCode: true, status: true, checkedInAt: true },
    });
    for (const b of travellers) {
      // Sin valor nuevo en el historial (sería un cambio de esquema): mismo estado, con el detalle en el motivo.
      await tx.bookingEvent.create({ data: {
        bookingId: b.id, bookingCode: b.bookingCode, type: 'STATUS_CHANGED', fromStatus: b.status, toStatus: b.status,
        actorRole: user?.role ?? 'PANEL_SERVICE', actorUserId: p.actorUserId, reason: `Salida atrasada: de ${localTimeIn(new Date(original), zone)} a ${localTimeIn(to, zone)}`,
      } });
    }
    // Quien ya hizo el check-in está en el punto de encuentro, pero también necesita saber la hora nueva.
    for (const b of travellers) await enqueueNotifications(tx, b.id, [{ event: 'DEPARTURE_DELAYED', recipientRole: 'GUEST', version: String(p.minutes) }]);
    return travellers.map((b) => b.id);
  });
  if (!ids) return { ok: false, reason: 'invalid_delay' };
  await flushForBookings(ids);
  return { ok: true, changed: true, delayedTo: to, notified: ids.length };
}
