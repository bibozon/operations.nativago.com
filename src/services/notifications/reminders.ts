// Recordatorio al viajero ~24 h antes de la actividad. Lo llama el cron de avisos (cada 5 min): pone en la cola un
// BOOKING_REMINDER por reserva; la clave única (dedupeKey) garantiza un solo recordatorio aunque el cron repita.
// No se recuerda una reserva hecha menos de 12 h antes de empezar (la confirmación acaba de llegar) ni una ya
// cancelada o con check-in. Además, en actividades con contacto previo, PRECHECK_PENDING si el viajero tiene una duda sin responder; si se cancela después, la cola descarta el aviso al enviarlo (outbox.ts).
import prisma from '@/lib/db';
import { enqueueNotifications } from '@/services/notifications/outbox';

export const REMINDER_AHEAD_MS = 24 * 3_600_000;
export const MIN_LEAD_MS = 12 * 3_600_000;
/** Tiempo que se le da al operador para llamar antes de avisar que falta el contacto previo. */
export const PRECHECK_GRACE_MS = 3_600_000;

export async function scheduleReminders(now: Date = new Date(), limit = 200): Promise<{ scheduled: number }> {
  const bookings = await prisma.booking.findMany({
    where: { status: { not: 'CANCELLED' }, checkedInAt: null, date: { gt: now, lte: new Date(now.getTime() + REMINDER_AHEAD_MS) } },
    select: { id: true, date: true, createdAt: true, precheck: { select: { result: true } }, experience: { select: { precheckRequired: true } } },
    orderBy: { date: 'asc' },
    take: limit,
  });
  let scheduled = 0;
  for (const b of bookings) {
    // Requisitos con una duda sin resolver a un día de la salida: aviso a los dos.
    if (b.experience?.precheckRequired && (!b.precheck || b.precheck.result === 'QUESTION') && now.getTime() - new Date(b.createdAt).getTime() >= PRECHECK_GRACE_MS) {
      await enqueueNotifications(prisma, b.id, [{ event: 'PRECHECK_PENDING', recipientRole: 'GUEST' }, { event: 'PRECHECK_PENDING', recipientRole: 'OPERATOR' }]);
    }
    if (new Date(b.date).getTime() - new Date(b.createdAt).getTime() < MIN_LEAD_MS) continue;
    await enqueueNotifications(prisma, b.id, [{ event: 'BOOKING_REMINDER', recipientRole: 'GUEST' }]);
    scheduled++;
  }
  return { scheduled };
}
