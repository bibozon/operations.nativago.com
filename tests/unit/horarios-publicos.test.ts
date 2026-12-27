import { describe, expect, it, vi } from 'vitest';

const calls: any[] = [];
const rows: any = { slots: [], bookings: [] };
vi.mock('@/lib/db', () => ({ default: { availabilitySlot: { findMany: async (args: any) => { calls.push(args); return rows.slots; }, findFirst: async () => rows.last ?? null }, booking: { findMany: async () => rows.bookings } } }));
const { PrismaSlotRepository } = await import('@/infrastructure/persistence/prisma/PrismaSlotRepository');

describe('horarios públicos (/api/catalog/slots)', () => {
  it('filtra por la hora de inicio: un horario de hoy más tarde sigue a la venta', async () => {
    await new PrismaSlotRepository().findAvailableByExperience('e1');
    expect(calls[0].where.startTime.gt).toBeInstanceOf(Date);
    expect(calls[0].where.date).toBeUndefined();
  });

  it('informa los lugares que quedan en cada salida; la agotada llega con 0', async () => {
    const at = (h: number) => new Date(`2030-01-05T${h}:00:00Z`);
    rows.slots = [12, 17].map((h) => ({ id: `s${h}`, experienceId: 'e1', date: new Date('2030-01-05T03:00:00Z'), startTime: at(h), capacity: 10 }));
    rows.bookings = [{ date: at(12), guests: 10 }, { date: at(17), guests: 4 }];
    expect((await new PrismaSlotRepository().findAvailableByExperience('e1')).map((s) => s.capacity)).toEqual([0, 6]);
  });

  it('si se acabaron los horarios lo dice (último, con 0 lugares); la lista vacía es solo para quien nunca publicó', async () => {
    rows.slots = [];
    expect(await new PrismaSlotRepository().findAvailableByExperience('e1')).toEqual([]);
    rows.last = { id: 'viejo', date: new Date('2020-01-05T03:00:00Z'), startTime: new Date('2020-01-05T12:00:00Z'), capacity: 9 };
    expect(await new PrismaSlotRepository().findAvailableByExperience('e1')).toMatchObject([{ id: 'viejo', date: '2020-01-05', capacity: 0 }]);
  });
});
