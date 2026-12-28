// Hora real de una reserva: la publicada, o la nueva si el operador atrasó la salida (departure.ts). Solo lee.
import prisma from '@/lib/db';

export const MINUTE = 60_000;

type Db = Pick<typeof prisma, 'availabilitySlot'>;

/** La salida publicada a la que pertenece una reserva: misma actividad y mismo minuto. */
export async function departureOf(db: Db, experienceId: string, date: Date) {
  const from = new Date(Math.floor(new Date(date).getTime() / MINUTE) * MINUTE);
  return db.availabilitySlot.findFirst({
    where: { experienceId, startTime: { gte: from, lt: new Date(from.getTime() + MINUTE) } },
    select: { id: true, startTime: true, delayedTo: true },
  });
}

/** Hora a la que sale de verdad: la nueva si se atrasó; si no, la reservada. */
export async function startOf(booking: { experienceId: string; date: Date }): Promise<{ start: Date; delayedTo: Date | null }> {
  const slot = await departureOf(prisma, booking.experienceId, booking.date);
  const delayedTo = slot?.delayedTo ?? null;
  return { start: delayedTo ?? new Date(booking.date), delayedTo };
}
