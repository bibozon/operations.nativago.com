// Cupo de UN día local de una actividad y de cada salida de ese día: capacidad (AvailabilitySlot del día o Experience.capacity), reservas activas y
// lugares bloqueados por ventas externas (CapacityHold). Se llama DENTRO de la transacción Serializable de la reserva,
// así dos reservas simultáneas y un bloqueo nuevo nunca pasan juntos el mismo último lugar.
import type { Prisma } from '@prisma/client';
import { dayWindowIn } from '@/lib/dayWindow';

export interface DayUsage {
  start: Date;
  end: Date;
  /** 0 = sin límite configurado (compatibilidad con actividades que nunca lo definieron). */
  capacity: number;
  booked: number;
  held: number;
  /** null cuando no hay límite. */
  remaining: number | null;
  /** Lo que se puede reservar a ESA hora: lo que queda en su salida, sin pasar de lo que queda en el día. null = sin límite. */
  bookable: number | null;
  /**
   * ¿A esa hora hay salida? `free` = la actividad nunca publicó horarios: vale cualquier hora con el cupo del día.
   * `none` = trabaja con horarios y ese no es uno: no se vende (tampoco cuando se le acaban los publicados).
   */
  departure: 'published' | 'free' | 'none';
}

/** Un minuto: dos horas de inicio son la misma salida si coinciden en el minuto. */
const MINUTE = 60_000;
export const sameDeparture = (a: Date, b: Date): boolean => Math.floor(+a / MINUTE) === Math.floor(+b / MINUTE);

/**
 * Lugares libres de cada salida. Una reserva cuenta en la salida de su misma hora; un bloqueo (venta externa), en las
 * salidas que empiezan mientras dura. Así 24 lugares a las 9:00 y 24 a las 14:00 no se convierten en 48 a las 9:00.
 */
export function seatsLeft(
  departure: { startTime: Date; capacity: number },
  bookings: { date: Date; guests: number }[],
  holds: { startsAt: Date; endsAt: Date; spots: number }[],
): number {
  const sold = bookings.reduce((n, b) => n + (sameDeparture(new Date(b.date), departure.startTime) ? b.guests : 0), 0);
  const held = holds.reduce((n, h) => n + (h.startsAt <= departure.startTime && h.endsAt > departure.startTime ? h.spots : 0), 0);
  return Math.max(0, departure.capacity - sold - held);
}

type Tx = Pick<Prisma.TransactionClient, 'availabilitySlot' | 'booking' | 'capacityHold'>;

/**
 * Los bloqueos se leen SOLO con CMS_CAPACITY_HOLDS=on. El build no aplica migraciones (se aplican a mano, con
 * respaldo: runbook): sin la tabla, consultarla abortaría la transacción de TODAS las reservas. Se enciende después
 * de aplicar 20261225000000_capacity_holds en esa base.
 */
export const capacityHoldsEnabled = (env: Record<string, string | undefined> = process.env): boolean => env.CMS_CAPACITY_HOLDS === 'on';

/** ¿La actividad trabaja con horarios? Basta con que haya publicado alguno, aunque ya haya pasado. */
export async function usesSchedule(tx: Pick<Prisma.TransactionClient, 'availabilitySlot'>, experienceId: string): Promise<boolean> {
  return (await tx.availabilitySlot.findFirst({ where: { experienceId }, select: { id: true } })) !== null;
}

export async function dayUsage(
  tx: Tx,
  input: { experienceId: string; at: Date; timeZone: string; baseCapacity: number },
): Promise<DayUsage> {
  const { start, end } = dayWindowIn(input.at, input.timeZone);
  const daySlots = await tx.availabilitySlot.findMany({ where: { experienceId: input.experienceId, date: { gte: start, lt: end } } });
  const slotAt = daySlots.find((s) => sameDeparture(new Date(s.startTime), input.at));
  const departure = slotAt ? 'published' as const : daySlots.length > 0 || (await usesSchedule(tx, input.experienceId)) ? 'none' as const : 'free' as const;
  const capacity = daySlots.length > 0 ? daySlots.reduce((sum, s) => sum + s.capacity, 0) : input.baseCapacity;
  if (capacity <= 0) return { start, end, capacity: 0, booked: 0, held: 0, remaining: null, bookable: null, departure };

  const bookings = await tx.booking.findMany({
    where: { experienceId: input.experienceId, date: { gte: start, lt: end }, status: { not: 'CANCELLED' } },
    select: { date: true, guests: true },
  });
  // Un bloqueo cuenta en el día si se cruza con él (empieza antes del fin y termina después del inicio).
  const holds = capacityHoldsEnabled()
    ? await tx.capacityHold.findMany({ where: { experienceId: input.experienceId, startsAt: { lt: end }, endsAt: { gt: start } }, select: { startsAt: true, endsAt: true, spots: true } })
    : [];
  const booked = bookings.reduce((n, b) => n + b.guests, 0);
  const held = holds.reduce((n, h) => n + h.spots, 0);
  const remaining = Math.max(0, capacity - booked - held);
  const bookable = slotAt ? Math.min(remaining, seatsLeft(slotAt, bookings, holds)) : departure === 'none' ? 0 : remaining;
  return { start, end, capacity, booked, held, remaining, bookable, departure };
}
