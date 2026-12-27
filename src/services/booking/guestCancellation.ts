// Cancelación por el propio viajero. Regla (decisión del dueño, 27-dic-2026): hasta la hora de salida. En la Fase 1 no
// paga nada por adelantado, así que cancelar tarde no cuesta y el operador recupera el lugar. Al cobrar en línea (Fase 2)
// se revisa con el abogado.
import prisma from '@/lib/db';
import { langForCountry } from '@/services/notifications/emailTemplates';
import { guestReason } from './cancelReasons';
import { changeBookingStatus } from './transitions';

export type GuestCancelResult = { ok: true } | { ok: false; reason: 'not_found' | 'already_cancelled' | 'checked_in' | 'too_late' };

/** Código + correo son la prueba de que la reserva es suya: lo que no coincide responde igual que lo que no existe. */
export async function cancelByGuest(p: { bookingCode: string; email: string; reasonCode?: unknown; now?: number }): Promise<GuestCancelResult> {
  const read = () => prisma.booking.findUnique({ where: { bookingCode: p.bookingCode }, include: { experience: { select: { country: { select: { code: true } } } } } });
  const refusal = (b: { status: string; checkedInAt: Date | null; date: Date }) =>
    b.status === 'CANCELLED' ? 'already_cancelled' as const
      // Con check-in ya está en la actividad: cancelar borraría una asistencia real (ventas y comisión).
      : b.checkedInAt ? 'checked_in' as const
        : (p.now ?? Date.now()) >= new Date(b.date).getTime() ? 'too_late' as const : null;

  const booking = await read();
  if (!booking || booking.customerEmail !== p.email) return { ok: false, reason: 'not_found' };
  const no = refusal(booking);
  if (no) return { ok: false, reason: no };

  // Motivo opcional y de una lista: nunca se le pide que explique (ni que cuente nada de su salud).
  const why = guestReason(p.reasonCode, langForCountry(booking.experience.country?.code));
  const done = await changeBookingStatus({
    bookingCode: p.bookingCode, to: 'CANCELLED', actor: { role: 'CUSTOMER' }, reason: why?.text ?? null, cancelCode: why?.code ?? null, onlyWithoutCheckIn: true,
  });
  if (done.ok) return { ok: true };
  const now = await read(); // cambió mientras cancelaba (check-in o cancelación del operador)
  return { ok: false, reason: (now && refusal(now)) || 'already_cancelled' };
}
