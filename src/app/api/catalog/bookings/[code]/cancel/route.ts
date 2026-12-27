import { NextRequest, NextResponse } from 'next/server';
import { cancelByGuest } from '@/services/booking/guestCancellation';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// `code` es estable (lo lee el sitio); `error` es el texto que ya mostraba el Marketplace.
const REFUSALS = {
  not_found: { status: 404, error: 'Reserva no encontrada' },
  already_cancelled: { status: 400, error: 'La reserva ya fue cancelada' },
  checked_in: { status: 400, error: 'Ya hiciste el check-in: esta reserva no se puede cancelar.' },
  too_late: { status: 400, error: 'La hora de la actividad ya llegó: no se puede cancelar en línea. Contacta al operador por WhatsApp.' },
} as const;

// Cancelación por el propio viajero (código + correo). La regla está en services/booking/guestCancellation.ts.
export async function POST(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const email = typeof body?.email === 'string' ? body.email.toLowerCase().trim() : '';
  if (!EMAIL_RE.test(email)) return NextResponse.json({ error: 'email inválido' }, { status: 400 });

  const r = await cancelByGuest({ bookingCode: code, email, reasonCode: body?.reasonCode });
  if (r.ok) return NextResponse.json({ ok: true });
  const { status, error } = REFUSALS[r.reason];
  return NextResponse.json({ error, code: r.reason }, { status });
}
