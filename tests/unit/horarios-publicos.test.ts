import { describe, expect, it, vi } from 'vitest';

const calls: any[] = [];
vi.mock('@/lib/db', () => ({ default: { availabilitySlot: { findMany: async (args: any) => { calls.push(args); return []; } } } }));
const { PrismaSlotRepository } = await import('@/infrastructure/persistence/prisma/PrismaSlotRepository');

describe('horarios públicos (/api/catalog/slots)', () => {
  it('filtra por la hora de inicio: un horario de hoy más tarde sigue a la venta', async () => {
    await new PrismaSlotRepository().findAvailableByExperience('e1');
    expect(calls[0].where.startTime.gt).toBeInstanceOf(Date);
    expect(calls[0].where.date).toBeUndefined();
  });
});
