import prisma from '@/lib/db';
import { capacityHoldsEnabled, seatsLeft } from '@/services/booking/capacity';
import type { SlotListItem, SlotRepository } from '@/domain/repositories/SlotRepository';

export class PrismaSlotRepository implements SlotRepository {
  async findAvailableByExperience(experienceId: string): Promise<SlotListItem[]> {
    const now = new Date();
    // Por la HORA DE INICIO, no por `date` (medianoche local del día): antes, desde las 00:00 en Brasil desaparecían
    // todos los horarios de HOY aunque empezaran más tarde, justo lo que necesita una reserva del mismo día.
    const slots = await prisma.availabilitySlot.findMany({
      where: {
        experienceId,
        startTime: { gt: now },
        capacity: { gt: 0, lte: 50 },
      },
      orderBy: [{ startTime: 'asc' }],
    });

    if (slots.length === 0) {
      // Trabaja con horarios pero ya no le queda ninguno: se envía el último, con 0 lugares. Una lista vacía significa
      // «sin horarios, cualquier hora», y se venderían días en los que el operador no sale.
      const last = await prisma.availabilitySlot.findFirst({ where: { experienceId }, orderBy: { startTime: 'desc' } });
      return last ? [{ id: last.id, experienceId, date: last.date.toISOString().split('T')[0], startTime: last.startTime.toISOString(), capacity: 0 }] : [];
    }
    // `capacity` = lugares que QUEDAN en esa salida; 0 = agotada (se envía igual: el sitio la muestra como agotada).
    const last = new Date(+slots[slots.length - 1].startTime + 60_000);
    const [bookings, holds] = await Promise.all([
      prisma.booking.findMany({ where: { experienceId, date: { gte: now, lt: last }, status: { not: 'CANCELLED' } }, select: { date: true, guests: true } }),
      capacityHoldsEnabled()
        ? prisma.capacityHold.findMany({ where: { experienceId, startsAt: { lt: last }, endsAt: { gt: now } }, select: { startsAt: true, endsAt: true, spots: true } })
        : [],
    ]);

    return slots.map((s) => ({
      id: s.id,
      experienceId: s.experienceId,
      date: s.date.toISOString().split('T')[0],
      startTime: s.startTime.toISOString(),
      capacity: seatsLeft(s, bookings, holds),
    }));
  }
}
