import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/db';
import { precheckView } from '@/lib/precheck';
import { contactOpen } from '@/lib/contactWindow';
import { startOf } from '@/services/booking/startTime';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Detalle de una reserva por bookingCode — requiere el email del huésped
// como prueba de ownership (mismo modelo que el marketplace ya usaba).
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ code: string }> },
) {
  const { code } = await params;
  const email = req.nextUrl.searchParams.get('email')?.toLowerCase().trim();
  if (!email || !EMAIL_RE.test(email)) {
    return NextResponse.json({ error: 'email inválido' }, { status: 400 });
  }

  const booking = await prisma.booking.findUnique({
    where: { bookingCode: code },
    include: {
      experience: {
        select: {
          title: true,
          images: true,
          meetingPoint: true,
          meetingPointPhoto: true,
          precheckRequired: true,
          requirements: true,
          operator: { select: { phone: true } },
        },
      },
      country: { select: { defaultCurrency: { select: { code: true } } } },
      precheck: { select: { result: true, clearedGuests: true } },
    },
  });

  if (!booking || booking.customerEmail !== email) {
    return NextResponse.json({ error: 'Reserva no encontrada' }, { status: 404 });
  }

  const { delayedTo } = await startOf(booking);
  return NextResponse.json({
    id: booking.id,
    bookingCode: booking.bookingCode,
    experienceTitle: booking.experience.title,
    experienceImage: booking.experience.images[0] ?? null,
    date: booking.date,
    // «Saída atrasada»: la hora nueva, o null. `date` sigue siendo la reservada.
    delayedTo,
    guests: booking.guests,
    status: booking.status,
    amount: booking.amount,
    depositAmount: booking.depositAmount,
    remainingAmount: booking.remainingAmount,
    currency: booking.country?.defaultCurrency.code ?? 'COP',
    qrCode: booking.qrCode,
    createdAt: booking.createdAt,
    meetingPoint: booking.experience.meetingPoint,
    meetingPointPhoto: booking.experience.meetingPointPhoto,
    // Solo confirmada y desde 2 h antes de la salida; antes se habla por los mensajes.
    operatorPhone: contactOpen({ status: booking.status, date: booking.date, delayedTo }) ? booking.experience.operator.phone : null,
    // Si hubo check-in (asistencia confirmada): el sitio solo ofrece «avaliar» a quien vino.
    checkedIn: booking.checkedInAt !== null,
    // Contacto previo del operador (null si la actividad no lo exige). Solo el resultado, nunca datos de salud.
    precheck: (() => { const v = precheckView(booking); return v ? { ...v, requirements: booking.experience.requirements ?? null } : null; })(),
  });
}
