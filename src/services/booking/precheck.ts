// Requisitos (buceo y otras actividades de riesgo): el viajero los declara al reservar (`declare`); si tiene una duda, el operador
// le responde por los mensajes y anota SOLO el resultado. Nunca datos de salud (LGPD): el formulario médico lo recoge y lo guarda el operador.
// «No puede» para todo el grupo no se anota aquí: es una cancelación con el motivo `traveler_unfit` (operatorDecision.ts).
import prisma from '@/lib/db';
import type { PrecheckStatus } from '@/lib/precheck';
import { startOf } from './startTime';
import { enqueueNotifications, flushForBooking } from '@/services/notifications/outbox';

export const PRECHECK_RESULTS = ['CLEARED', 'NEEDS_DOCTOR'] as const;
export type PrecheckResult = (typeof PRECHECK_RESULTS)[number];
export const isPrecheckResult = (v: unknown): v is PrecheckResult => (PRECHECK_RESULTS as readonly unknown[]).includes(v);

export type RecordPrecheckResult = { ok: true; changed: boolean; status: PrecheckStatus; clearedGuests: number }
  | { ok: false; reason: 'not_found' | 'not_required' | 'cancelled' | 'checked_in' | 'past' };

/** Anota el resultado; se puede corregir hasta la hora de la actividad. El viajero recibe un correo cuando cambia. */
export async function recordPrecheck(p: {
  bookingCode: string; expectedOperatorId: string; actorUserId: number; result: PrecheckResult; clearedGuests?: number | null; now?: number;
}): Promise<RecordPrecheckResult> {
  const booking = await prisma.booking.findUnique({
    where: { bookingCode: p.bookingCode },
    select: { id: true, status: true, date: true, experienceId: true, guests: true, checkedInAt: true, precheck: true, experience: { select: { operatorId: true, precheckRequired: true } } },
  });
  if (!booking || booking.experience.operatorId !== p.expectedOperatorId) return { ok: false, reason: 'not_found' };
  if (!booking.experience.precheckRequired) return { ok: false, reason: 'not_required' };
  if (booking.status === 'CANCELLED') return { ok: false, reason: 'cancelled' };
  if (booking.checkedInAt) return { ok: false, reason: 'checked_in' };
  // Media hora de margen: en el muelle todavía se puede liberar a alguien (el check-in cierra 15 min después de la hora).
  if ((p.now ?? Date.now()) > (await startOf(booking)).start.getTime() + 30 * 60_000) return { ok: false, reason: 'past' };

  const n = p.clearedGuests;
  const clearedGuests = p.result === 'CLEARED' ? Math.min(Math.max(Number.isInteger(n) ? (n as number) : booking.guests, 1), booking.guests) : 0;
  const status = p.result === 'CLEARED' ? 'cleared' as const : 'needs_doctor' as const;
  if (booking.precheck?.result === p.result && booking.precheck.clearedGuests === clearedGuests) return { ok: true, changed: false, status, clearedGuests };

  const data = { result: p.result, clearedGuests, createdById: p.actorUserId };
  await prisma.$transaction(async (tx) => {
    await tx.bookingPrecheck.upsert({ where: { bookingId: booking.id }, create: { bookingId: booking.id, ...data }, update: data });
    await enqueueNotifications(tx, booking.id, [{ event: 'PRECHECK_UPDATED', recipientRole: 'GUEST', version: `${p.result}${clearedGuests}-${Date.now()}` }]);
  });
  await flushForBooking(booking.id);
  return { ok: true, changed: true, status, clearedGuests };
}

/** Al reservar: declara que cumple los requisitos, o que tiene una duda. Nunca se guarda cuál (podría ser un dato de salud). */
export const declaration = (guests: number, hasDoubt: boolean) => ({ result: hasDoubt ? 'QUESTION' : 'DECLARED', clearedGuests: hasDoubt ? 0 : guests });
