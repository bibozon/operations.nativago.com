import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, isStaffOrAbove } from '@/lib/requireRole';
import { performCheckIn } from '@/services/booking/checkin';

// El QR generado en la reserva codifica "NATIVAGO:<bookingCode>" (ver
// src/app/api/catalog/bookings/route.ts) — bookingCode es el identificador
// real, no el id numérico interno. La lógica (ventana de 2 h antes a 15 min
// después, historial, avisos, pioneros) vive en services/booking/checkin.ts,
// compartida con la ruta de servicio /api/internal/checkin.

export async function POST(req: NextRequest) {
  const auth = await requireAuth();

  const body = await req.json().catch(() => null);

  if (!body || typeof body.bookingCode !== 'string' || !body.bookingCode.trim()) {
    return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
  }

  const { bookingCode } = body as { bookingCode: string };

  // SUPERADMIN/SUPPORT pueden hacer check-in de cualquier reserva; el resto
  // (operadores) solo de las de su propio operador.
  const staff = isStaffOrAbove(auth.role);
  if (!staff && !auth.operatorId) {
    return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  }

  const result = await performCheckIn({
    bookingCode,
    actor: { role: auth.role, userId: auth.userId },
    expectedOperatorId: staff ? null : auth.operatorId,
  });

  if (result.ok) {
    // La solicitud de valoración al viajero la envía la cola de avisos (recordCheckIn la encola).
    return NextResponse.json({ ok: true, alreadyCheckedIn: result.alreadyCheckedIn });
  }

  switch (result.reason) {
    case 'not_found':
      return NextResponse.json({ error: 'Reserva no encontrada' }, { status: 404 });
    case 'other_operator':
      return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
    case 'cancelled':
      return NextResponse.json(
        { error: 'Esta reserva fue cancelada — no se puede hacer check-in' },
        { status: 409 },
      );
    case 'too_early':
      return NextResponse.json(
        { error: 'Todavía es muy pronto — el check-in se habilita 2 horas antes del inicio de la actividad' },
        { status: 409 },
      );
    case 'expired':
      return NextResponse.json(
        { error: 'El check-in ya cerró: se cierra 15 minutos después de la hora reservada' },
        { status: 409 },
      );
  }
}
