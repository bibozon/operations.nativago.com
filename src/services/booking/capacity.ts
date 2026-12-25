// Cupo de UN día local de una actividad: capacidad (AvailabilitySlot del día o Experience.capacity), reservas activas y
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
}

type Tx = Pick<Prisma.TransactionClient, 'availabilitySlot' | 'booking' | 'capacityHold'>;

/**
 * Los bloqueos se leen SOLO con CMS_CAPACITY_HOLDS=on. El build no aplica migraciones (se aplican a mano, con
 * respaldo: runbook): sin la tabla, consultarla abortaría la transacción de TODAS las reservas. Se enciende después
 * de aplicar 20261225000000_capacity_holds en esa base.
 */
export const capacityHoldsEnabled = (env: Record<string, string | undefined> = process.env): boolean => env.CMS_CAPACITY_HOLDS === 'on';

export async function dayUsage(
  tx: Tx,
  input: { experienceId: string; at: Date; timeZone: string; baseCapacity: number },
): Promise<DayUsage> {
  const { start, end } = dayWindowIn(input.at, input.timeZone);
  const daySlots = await tx.availabilitySlot.findMany({ where: { experienceId: input.experienceId, date: { gte: start, lt: end } } });
  const capacity = daySlots.length > 0 ? daySlots.reduce((sum, s) => sum + s.capacity, 0) : input.baseCapacity;
  if (capacity <= 0) return { start, end, capacity: 0, booked: 0, held: 0, remaining: null };

  const booked = await tx.booking.aggregate({
    _sum: { guests: true },
    where: { experienceId: input.experienceId, date: { gte: start, lt: end }, status: { not: 'CANCELLED' } },
  });
  // Un bloqueo cuenta en el día si se cruza con él (empieza antes del fin y termina después del inicio).
  const held = capacityHoldsEnabled()
    ? await tx.capacityHold.aggregate({ _sum: { spots: true }, where: { experienceId: input.experienceId, startsAt: { lt: end }, endsAt: { gt: start } } })
    : null;
  const b = booked._sum.guests ?? 0;
  const h = held?._sum.spots ?? 0;
  return { start, end, capacity, booked: b, held: h, remaining: Math.max(0, capacity - b - h) };
}
