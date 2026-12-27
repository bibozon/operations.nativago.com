import { describe, expect, it } from 'vitest';
import { commissionFor, countsForCommission, goalProgress } from '@/lib/pilotCommission';

const at = new Date('2026-12-20T13:00:00Z');

describe('comisión del piloto (fase 1)', () => {
  it('solo cuentan las reservas con check-in; CONFIRMED sin check-in NO (antes cobraba de más)', () => {
    expect(countsForCommission({ amount: 100, guests: 1, status: 'CONFIRMED', checkedInAt: at })).toBe(true);
    expect(countsForCommission({ amount: 100, guests: 1, status: 'CONFIRMED', checkedInAt: null })).toBe(false);
    expect(countsForCommission({ amount: 100, guests: 1, status: 'PENDING', checkedInAt: null })).toBe(false);
    expect(countsForCommission({ amount: 100, guests: 1, status: 'CANCELLED', checkedInAt: at })).toBe(false);
  });
  it('10 % del valor de las reservas con check-in', () => {
    const r = commissionFor([
      { amount: 360, guests: 2, status: 'CONFIRMED', checkedInAt: at },
      { amount: 250, guests: 1, status: 'CONFIRMED', checkedInAt: at },
      { amount: 999, guests: 1, status: 'CONFIRMED', checkedInAt: null }, // no se presentó
      { amount: 555, guests: 1, status: 'CANCELLED', checkedInAt: null },
    ]);
    expect(r).toEqual({ checkedInCount: 2, totalAmount: 610, commissionOwed: 61 });
  });
  it('si llegaron 4 de 5, la comisión va sobre 4; sin número (check-ins anteriores) cuentan todas', () => {
    expect(commissionFor([{ amount: 500, guests: 5, guestsArrived: 4, status: 'CONFIRMED', checkedInAt: at }])).toEqual({ checkedInCount: 1, totalAmount: 400, commissionOwed: 40 });
    expect(commissionFor([{ amount: 500, guests: 5, guestsArrived: null, status: 'CONFIRMED', checkedInAt: at }]).totalAmount).toBe(500);
  });
  it('meta colectiva de 100 con check-in', () => {
    expect(goalProgress(37)).toEqual({ totalCheckedIn: 37, goal: 100, pct: 37, reached: false });
    expect(goalProgress(130)).toMatchObject({ pct: 100, reached: true });
  });
});
