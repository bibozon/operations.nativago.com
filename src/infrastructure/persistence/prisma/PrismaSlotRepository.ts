import prisma from '@/lib/db';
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

    return slots.map((s) => ({
      id: s.id,
      experienceId: s.experienceId,
      date: s.date.toISOString().split('T')[0],
      startTime: s.startTime.toISOString(),
      capacity: s.capacity,
    }));
  }
}
