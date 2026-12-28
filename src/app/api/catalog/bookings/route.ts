import { declaration } from '@/services/booking/precheck';
import { enqueueNotifications, flushForBooking } from '@/services/notifications/outbox';
import { dayUsage } from '@/services/booking/capacity';
import { initialStatus } from '@/services/booking/transitions';
import { safeTimeZone } from '@/lib/dayWindow';
import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import QRCode from 'qrcode';
import prisma from '@/lib/db';
import { getActivePaymentProvider } from '@/infrastructure/payments/PaymentProviderRegistry';
import { generateUniqueBookingCode } from '@/lib/bookingCode';
import { checkRateLimit } from '@/lib/rateLimit';
import { hasValidServerKey } from '@/lib/serverKey';

export const runtime = 'nodejs';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

class CapacityError extends Error {
  constructor(public remainingSpots: number) {
    super('Capacity exceeded');
  }
}

class NoDepartureError extends Error {}

class OverlapError extends Error {
  constructor(public conflictTitle: string, public conflictDate: Date) {
    super('Schedule overlap');
  }
}

const MAX_SERIALIZATION_RETRIES = 3;

// Postgres aborta una transacción Serializable si detecta que su resultado
// no sería equivalente a correrla antes/después de otra transacción
// concurrente (código 40001 — Prisma lo expone como P2034). No es un error
// de negocio: es la señal de que hay que reintentar desde cero.
function isSerializationConflict(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034';
}

async function runSerializable<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 1; attempt <= MAX_SERIALIZATION_RETRIES; attempt++) {
    try {
      return await prisma.$transaction(fn, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (isSerializationConflict(error) && attempt < MAX_SERIALIZATION_RETRIES) {
        continue;
      }
      throw error;
    }
  }
  // Inalcanzable — el loop siempre retorna o lanza en su última iteración.
  throw new Error('runSerializable: retries exhausted unexpectedly');
}

// Reserva pública + inicio de pago. Consumido por el marketplace (o
// cualquier otro cliente de cara al público) — el CMS es la única fuente
// de verdad para reservas, ver plan de arquitectura "CMS como fuente
// única de servicios".
export async function POST(req: NextRequest) {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0] ?? 'unknown';
  const { ok: rlOk } = checkRateLimit(`booking:${ip}`, 20);
  if (!rlOk) {
    return NextResponse.json({ error: 'Demasiadas solicitudes. Intenta en unos minutos.' }, { status: 429 });
  }

  const data = await req.json().catch(() => null);
  if (!data) {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const { experienceId, date, guests, customerName, customerEmail, customerPhone, successUrl, cancelUrl, acceptedRequirements, requirementsDoubt } = data as {
    experienceId?: string;
    date?: string;
    guests?: number;
    customerName?: string;
    customerEmail?: string;
    customerPhone?: string;
    successUrl?: string;
    cancelUrl?: string;
    acceptedRequirements?: boolean;
    /** Tiene una duda sobre los requisitos: reserva igual y pregunta por los mensajes. */
    requirementsDoubt?: boolean;
  };

  if (!experienceId || !date || !guests || !customerName || !customerEmail) {
    return NextResponse.json({ error: 'Missing fields' }, { status: 400 });
  }

  if (!EMAIL_RE.test(customerEmail)) {
    return NextResponse.json({ error: 'customerEmail inválido' }, { status: 400 });
  }

  const exp = await prisma.experience.findUnique({
    where: { id: experienceId },
    include: {
      country: { include: { defaultCurrency: true, timezone: true } },
      operator: { select: { name: true, email: true, phone: true } },
      category: { select: { slug: true, depositRate: true } },
    },
  });

  // 404 en vez de 403: una experiencia PENDING/REJECTED no debe ser
  // reservable ni siquiera conociendo su id directamente (RN-EXP-09) — el
  // mismo código que "no existe" evita confirmar que el id es válido.
  if (!exp || exp.status !== 'PUBLISHED') {
    return NextResponse.json({ error: 'Experience not found' }, { status: 404 });
  }

  if (!exp.country) {
    return NextResponse.json({ error: 'Experience has no country configured' }, { status: 500 });
  }

  // Requisitos (buceo y otras de riesgo): el viajero los lee y declara que los cumple. El WhatsApp se usa el día de la salida
  // (el operador lo ve desde 2 h antes: lib/contactWindow.ts). Queda en el historial lo que declaró.
  if (exp.precheckRequired) {
    if (String(customerPhone ?? '').replace(/\D/g, '').length < 10) {
      return NextResponse.json({ error: 'Esta actividad exige un WhatsApp: el operador lo usa el día de la salida.', code: 'phone_required' }, { status: 400 });
    }
    if (acceptedRequirements !== true) {
      return NextResponse.json({ error: 'Lee y acepta los requisitos de la actividad para reservar.', code: 'requirements_required' }, { status: 400 });
    }
  }

  const safeGuests      = Math.max(1, Math.min(50, Number(guests) || 1));
  const price           = Number(exp.price);
  const total           = price * safeGuests;
  const normalizedEmail = customerEmail.toLowerCase().trim();
  // El porcentaje de anticipo es configurable por categoría en el CMS admin
  // (campo Category.depositRate). Por defecto es 15%; Buceo usa 50% por
  // los costos operativos previos a la actividad.
  const depositRate = exp.category?.depositRate ?? 0.15;
  const deposit = total * depositRate;
  const remaining = total - deposit;
  const currencyCode = exp.country.defaultCurrency.code;
  const bookingDate = new Date(date);

  const bookingCode = await generateUniqueBookingCode();

  // Control de cupo: no se permite que la suma de guests de reservas activas
  // para el mismo día calendario exceda el cupo del día (ver detalle del
  // cálculo de dayCapacity más abajo). capacity === 0 y sin AvailabilitySlot
  // definido se trata como "sin límite configurado", para no romper
  // experiencias que nunca lo definieron.
  // El conteo + creación corren en una transacción Serializable (no el
  // default Read Committed de Postgres): dos requests concurrentes para el
  // último cupo ya no pueden leer el mismo "alreadyBooked" y pasar ambas la
  // validación — Postgres aborta una de las dos con 40001/P2034, y
  // runSerializable() la reintenta desde cero (hasta 3 veces) en vez de
  // dejar pasar la sobreventa. Cierra el hueco de aislamiento que quedó
  // documentado en la auditoría de negocio de esta sesión.
  let booking;
  try {
    booking = await runSerializable(async (tx) => {
      // ── Capacity check (per día calendario) ─────────────────────────────
      // Antes esto comparaba `date` por IGUALDAD EXACTA de timestamp, así
      // que dos reservas del mismo día pero con minutos distintos (el
      // marketplace deja elegir hora libremente, ver experiences/[id]/reservar)
      // nunca se sumaban entre sí — cada una obtenía su propio cupo completo
      // de exp.capacity. Se agrupa por día calendario para cerrar ese hueco.
      //
      // Si el operador configuró AvailabilitySlot para ese día (pantalla
      // /admin/experiences/[id]/availability — ya existía, pero ningún otro
      // código la leía), esa capacidad manda sobre exp.capacity; si no hay
      // slot para el día, se usa exp.capacity como antes (compatibilidad
      // con operadores que no usan cupos por día).
      // Día LOCAL de la actividad (zona de su país), no el día UTC del servidor. Incluye los lugares bloqueados por
      // ventas externas (CapacityHold). Ver services/booking/capacity.ts.
      const usage = await dayUsage(tx, {
        experienceId: exp.id,
        at: bookingDate,
        timeZone: safeTimeZone(exp.country?.timezone?.ianaName),
        baseCapacity: exp.capacity,
      });
      if (usage.departure === 'none') throw new NoDepartureError();
      if (usage.bookable !== null && safeGuests > usage.bookable) {
        throw new CapacityError(usage.bookable);
      }

      // ── Overlap check (per-traveler) ───────────────────────────────────────
      // Two activities overlap when their time windows intersect:
      //   newStart < existEnd  AND  newEnd > existStart
      // We compute newEnd from durationMinutes; for existing bookings we join
      // through experience to get their durationMinutes too.
      const newEnd = new Date(bookingDate.getTime() + exp.durationMinutes * 60_000);

      const nearbyBookings = await tx.booking.findMany({
        where: {
          customerEmail: normalizedEmail,
          status: { not: 'CANCELLED' },
          // Keep the query tight: only fetch bookings whose start falls before
          // the new activity ends (first half of the overlap condition).
          // The second half (existEnd > newStart) is evaluated in JS below.
          date: {
            gte: new Date(bookingDate.getTime() - 24 * 60 * 60_000), // conservative lower bound
            lte: newEnd,
          },
        },
        select: {
          date: true,
          experience: { select: { title: true, durationMinutes: true } },
        },
      });

      for (const b of nearbyBookings) {
        const existStart = b.date;
        const existEnd   = new Date(existStart.getTime() + b.experience.durationMinutes * 60_000);
        // Full overlap test
        if (bookingDate < existEnd && newEnd > existStart) {
          throw new OverlapError(b.experience.title, existStart);
        }
      }
      // ── End overlap check ──────────────────────────────────────────────────

      const created = await tx.booking.create({
        data: {
          bookingCode,
          experienceId: exp.id,
          countryId: exp.countryId,
          date: bookingDate,
          guests: safeGuests,
          status: initialStatus(usage.departure, deposit),
          customerName: customerName.slice(0, 100),
          customerEmail: customerEmail.toLowerCase().trim(),
          customerPhone: customerPhone ? String(customerPhone).slice(0, 30) : null,
          amount: total,
          depositAmount: deposit,
          remainingAmount: remaining,
          // Piloto: sin anticipo (deposit === 0) la reserva no pasa por
          // pasarela de pago — el 100% se paga en persona al operador y
          // queda registrado como NOT_REQUIRED/FREE en vez de PENDING/DEPOSIT.
          paymentStatus: deposit > 0 ? 'PENDING' : 'NOT_REQUIRED',
          paymentType: deposit > 0 ? 'DEPOSIT' : 'FREE',
        },
      });

      // Historial + avisos (viajero y operador) en la misma transacción que
      // crea la reserva: si la reserva se guarda, los avisos quedan en cola.
      await tx.bookingEvent.create({
        data: {
          bookingId: created.id,
          bookingCode,
          type: 'CREATED',
          toStatus: created.status,
          actorRole: 'CUSTOMER',
          reason: exp.precheckRequired ? (requirementsDoubt === true ? 'Leyó los requisitos y tiene una duda' : 'Leyó los requisitos y declaró que los cumple') : null,
        },
      });
      if (exp.precheckRequired) await tx.bookingPrecheck.create({ data: { bookingId: created.id, ...declaration(safeGuests, requirementsDoubt === true) } });
      await enqueueNotifications(tx, created.id, [
        // Un solo correo al viajero: «confirmada» si ya lo está, o «pedido recibido» si espera al operador.
        { event: created.status === 'CONFIRMED' ? 'BOOKING_CONFIRMED' : 'BOOKING_CREATED', recipientRole: 'GUEST' },
        { event: 'BOOKING_CREATED', recipientRole: 'OPERATOR' },
      ]);
      return created;
    });
  } catch (error) {
    if (error instanceof NoDepartureError) {
      return NextResponse.json({ error: 'No hay salida a esa hora. Elige uno de los horarios publicados.', code: 'no_departure' }, { status: 409 });
    }
    if (error instanceof CapacityError) {
      return NextResponse.json(
        {
          error:
            error.remainingSpots > 0
              ? `Cupo insuficiente para esta fecha. Quedan ${error.remainingSpots} lugar(es) disponibles.`
              : 'No quedan cupos disponibles para esta fecha.',
        },
        { status: 409 },
      );
    }
    if (error instanceof OverlapError) {
      const timeStr = error.conflictDate.toLocaleTimeString('es-CO', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'America/Bogota',
      });
      return NextResponse.json(
        {
          error: `Ya tienes una reserva para "${error.conflictTitle}" que se superpone con este horario (${timeStr}). Por favor elige otra fecha u hora.`,
        },
        { status: 409 },
      );
    }
    throw error;
  }

  let qrCode: string | null = null;
  try {
    qrCode = await QRCode.toDataURL(`NATIVAGO:${bookingCode}`);
    await prisma.booking.update({ where: { id: booking.id }, data: { qrCode } });
  } catch (error) {
    console.error('Failed to generate QR code for booking', error);
  }

  // Envío inmediato best-effort de los avisos; lo que no salga lo reintenta el cron.
  await flushForBooking(booking.id);

  const base = process.env.NEXT_PUBLIC_BASE_URL ?? 'http://localhost:3001';
  let redirectUrl: string | null = null;
  // Piloto: sin anticipo no hay nada que cobrar — no se crea sesión de pago.
  // (deposit === 0 para toda categoría/país mientras dure el piloto.)
  if (deposit > 0) {
    try {
      const paymentProvider = await getActivePaymentProvider(exp.country.id);

      const session = await paymentProvider.createCheckoutSession({
        amount: { amount: deposit, currencyCode },
        description: exp.title,
        successUrl: successUrl ?? `${base}/success?booking=${booking.id}`,
        cancelUrl: cancelUrl ?? `${base}/cancel`,
        metadata: { bookingId: booking.id.toString(), bookingCode, customerEmail: booking.customerEmail },
      });
      redirectUrl = session.redirectUrl;
    } catch (error) {
      console.error('Failed to create checkout session', error);
      // No es fatal: la reserva ya quedó registrada (status PENDING). El
      // caller decide cómo coordinar el pago si no hay pasarela disponible
      // (p.ej. el marketplace hoy coordina el depósito por WhatsApp).
    }
  }

  return NextResponse.json(
    {
      id: booking.id,
      bookingCode,
      experienceTitle: exp.title,
      date: booking.date,
      guests: booking.guests,
      status: booking.status,
      amount: total,
      depositAmount: deposit,
      remainingAmount: remaining,
      currency: currencyCode,
      qrCode,
      redirectUrl,
      operator: {
        name: exp.operator.name,
        // Sin contacto directo al reservar: se habla por los mensajes (lib/contactWindow.ts).
        email: null,
        phone: null,
      },
    },
    { status: 201 },
  );
}

// Lista las reservas de un huésped por email — mismo modelo de "ownership
// por email" que ya usaba el marketplace (sin login del lado del CMS).
// Con `?all=true` + header x-internal-api-key correcto, devuelve todas las
// reservas (uso interno: paneles admin/ventas del marketplace).
// Solo con clave de servidor válida (ver lib/serverKey.ts).
export async function GET(req: NextRequest) {
  const wantsAll = req.nextUrl.searchParams.get('all') === 'true';

  if (wantsAll) {
    // Acepta dos esquemas por compatibilidad: el header interno legado
    // (x-internal-api-key + INTERNAL_API_KEY) y el Bearer token que el
    // marketplace ya usa para /api/orders (CMS_ORDERS_API_KEY) — mismo
    // secreto conceptual, dos nombres, hasta que se unifiquen.
    if (!hasValidServerKey(req.headers)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const bookings = await prisma.booking.findMany({
      include: {
        experience: { select: { title: true } },
        country: { select: { code: true, defaultCurrency: { select: { code: true } } } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return NextResponse.json(
      bookings.map((b) => ({
        id: b.id,
        bookingCode: b.bookingCode,
        experienceTitle: b.experience.title,
        guestName: b.customerName,
        guestEmail: b.customerEmail,
        guestPhone: b.customerPhone,
        date: b.date,
        guests: b.guests,
        status: b.status,
        amount: b.amount,
        depositAmount: b.depositAmount,
        currency: b.country?.defaultCurrency.code ?? 'COP',
        countryCode: b.country?.code ?? 'CO',
        createdAt: b.createdAt,
      })),
    );
  }

  // Listar por correo devuelve códigos de reserva y montos: solo el servidor
  // del Marketplace (que ya autentica al viajero) puede pedirlo, no cualquiera
  // que conozca un correo.
  if (!hasValidServerKey(req.headers)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const email = req.nextUrl.searchParams.get('email')?.toLowerCase().trim();
  if (!email || !EMAIL_RE.test(email)) {
    return NextResponse.json({ error: 'email inválido' }, { status: 400 });
  }

  const bookings = await prisma.booking.findMany({
    where: { customerEmail: email },
    include: {
      experience: { select: { title: true, images: true } },
      country: { select: { defaultCurrency: { select: { code: true } } } },
    },
    orderBy: { createdAt: 'desc' },
  });

  return NextResponse.json(
    bookings.map((b) => ({
      id: b.id,
      bookingCode: b.bookingCode,
      experienceTitle: b.experience.title,
      experienceImage: b.experience.images[0] ?? null,
      date: b.date,
      guests: b.guests,
      status: b.status,
      amount: b.amount,
      depositAmount: b.depositAmount,
      currency: b.country?.defaultCurrency.code ?? 'COP',
      createdAt: b.createdAt,
    })),
  );
}
