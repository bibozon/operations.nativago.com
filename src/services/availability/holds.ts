// Bloqueos de cupo (CapacityHold) de un operador: lugares que vendió por fuera de NativaGo. Una sola implementación
// para las rutas internas que usa el panel nuevo (y, después, la sincronización iCal / gestor de canales).
// Siempre se verifica que la actividad sea DEL operador que pide (el panel manda el operatorId de la sesión).
import prisma from '@/lib/db';
import { safeTimeZone } from '@/lib/dayWindow';
import { dayUsage, type DayUsage } from '@/services/booking/capacity';

export const HOLD_LIMITS = { spotsMax: 50, noteMax: 200, maxHours: 24, pastToleranceMs: 24 * 3_600_000, listMaxDays: 400 } as const;
export type HoldError = 'invalid' | 'not_found' | 'in_past';

export interface HoldInput {
  experienceId: string;
  startsAt: Date;
  /** Si falta, se usa la duración de la actividad. */
  endsAt: Date | null;
  spots: number;
  note: string | null;
}

const parseDate = (v: unknown): Date | null => {
  if (typeof v !== 'string' || !v.trim()) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** Validación de forma (pura). La nota no lleva datos del viajero: el panel lo pide en la pantalla. */
export function parseHoldInput(raw: Record<string, unknown>): { ok: true; input: HoldInput } | { ok: false; error: 'invalid' } {
  const experienceId = typeof raw.experienceId === 'string' ? raw.experienceId.trim() : '';
  const startsAt = parseDate(raw.startsAt);
  const endsAt = raw.endsAt == null || raw.endsAt === '' ? null : parseDate(raw.endsAt);
  const spots = Number(raw.spots);
  const note = typeof raw.note === 'string' && raw.note.trim() ? raw.note.trim().slice(0, HOLD_LIMITS.noteMax) : null;
  if (!experienceId || experienceId.length > 40 || !startsAt) return { ok: false, error: 'invalid' };
  if (raw.endsAt != null && raw.endsAt !== '' && !endsAt) return { ok: false, error: 'invalid' };
  if (!Number.isInteger(spots) || spots < 1 || spots > HOLD_LIMITS.spotsMax) return { ok: false, error: 'invalid' };
  if (endsAt && (endsAt <= startsAt || endsAt.getTime() - startsAt.getTime() > HOLD_LIMITS.maxHours * 3_600_000)) return { ok: false, error: 'invalid' };
  return { ok: true, input: { experienceId, startsAt, endsAt, spots, note } };
}

export interface HoldView {
  id: string;
  experienceId: string;
  experienceTitle: string;
  startsAt: string;
  endsAt: string;
  spots: number;
  source: string;
  note: string | null;
}

/** Crea un bloqueo MANUAL. Devuelve también cómo queda el cupo de ese día (el bloqueo se guarda aunque lo supere:
 *  refleja una venta que YA ocurrió; el aviso de «sobrevendido» lo muestra el panel). */
export async function createManualHold(args: { operatorId: string; input: HoldInput; createdById: number | null; nowMs: number }):
  Promise<{ ok: true; hold: HoldView; day: DayUsage } | { ok: false; error: HoldError }> {
  const exp = await prisma.experience.findFirst({
    where: { id: args.input.experienceId, operatorId: args.operatorId },
    select: { id: true, title: true, durationMinutes: true, capacity: true, country: { select: { timezone: { select: { ianaName: true } } } } },
  });
  if (!exp) return { ok: false, error: 'not_found' };
  if (args.input.startsAt.getTime() < args.nowMs - HOLD_LIMITS.pastToleranceMs) return { ok: false, error: 'in_past' };
  const minutes = exp.durationMinutes > 0 ? Math.min(exp.durationMinutes, HOLD_LIMITS.maxHours * 60) : 120;
  const endsAt = args.input.endsAt ?? new Date(args.input.startsAt.getTime() + minutes * 60_000);
  const timeZone = safeTimeZone(exp.country?.timezone?.ianaName);

  const { hold, day } = await prisma.$transaction(async (tx) => {
    const hold = await tx.capacityHold.create({
      data: { experienceId: exp.id, startsAt: args.input.startsAt, endsAt, spots: args.input.spots, source: 'MANUAL', note: args.input.note, createdById: args.createdById },
    });
    const day = await dayUsage(tx, { experienceId: exp.id, at: args.input.startsAt, timeZone, baseCapacity: exp.capacity });
    return { hold, day };
  });
  return { ok: true, hold: toView(hold, exp.title), day };
}

/** Bloqueos del operador que se cruzan con [from, to). */
export async function listHolds(args: { operatorId: string; from: Date; to: Date }): Promise<HoldView[]> {
  const rows = await prisma.capacityHold.findMany({
    where: { experience: { operatorId: args.operatorId }, startsAt: { lt: args.to }, endsAt: { gt: args.from } },
    include: { experience: { select: { title: true } } },
    orderBy: { startsAt: 'asc' },
    take: 500,
  });
  return rows.map((r) => toView(r, r.experience.title));
}

/** Borra un bloqueo MANUAL del operador (los sincronizados los maneja su sincronización). */
export async function deleteManualHold(args: { operatorId: string; id: string }): Promise<boolean> {
  const { count } = await prisma.capacityHold.deleteMany({ where: { id: args.id, source: 'MANUAL', experience: { operatorId: args.operatorId } } });
  return count > 0;
}

function toView(h: { id: string; experienceId: string; startsAt: Date; endsAt: Date; spots: number; source: string; note: string | null }, title: string): HoldView {
  return { id: h.id, experienceId: h.experienceId, experienceTitle: title, startsAt: h.startsAt.toISOString(), endsAt: h.endsAt.toISOString(), spots: h.spots, source: h.source, note: h.note };
}
