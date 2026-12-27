'use server';

import { revalidatePath } from 'next/cache';
import prisma from '@/lib/db';
import { requireAuth } from '@/lib/requireRole';
import { mayDecideBooking } from '@/services/booking/operatorDecision';
import { changeBookingStatus } from '@/services/booking/transitions';

// Cancelación iniciada por el operador (clima, imprevisto): sin el corte de 24 h del viajero. La hace el gerente o el
// equipo NativaGo, no el operário (services/booking/operatorDecision.ts).
export async function cancelOperatorBooking(formData: FormData): Promise<void> {
  const auth = await requireAuth();
  const bookingCode = (formData.get('bookingCode') as string | null) ?? '';
  const reason = ((formData.get('reason') as string | null) ?? '').trim().slice(0, 300) || null;

  if (!bookingCode) return;

  const booking = await prisma.booking.findUnique({
    where: { bookingCode },
    include: { experience: { select: { title: true, operatorId: true } } },
  });

  if (!booking) return;

  if (!(await mayDecideBooking(auth, booking.experience.operatorId))) {
    return; // no es su reserva o no es gerente — no-op silencioso, igual que addSlot/deleteSlot
  }

  if (booking.status === 'CANCELLED' || booking.checkedInAt) return;

  // El servicio valida la transición, guarda el historial y encola el correo
  // de cancelación (con reintentos) en vez de enviarlo aquí "a ciegas".
  await changeBookingStatus({
    bookingCode,
    to: 'CANCELLED',
    actor: { role: auth.role, userId: auth.userId },
    reason,
  });

  revalidatePath('/admin/agency');
  revalidatePath('/admin/freelance');
}
