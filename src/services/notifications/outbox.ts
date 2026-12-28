// Cola de avisos (outbox): cada cambio importante de una reserva escribe filas
// PENDING en la MISMA transacción que el cambio; un procesador las envía con
// reintentos. Si el proveedor de correo falla o no está configurado, el aviso no
// se pierde ni rompe la reserva: queda en cola hasta que se pueda enviar.

import { precheckView } from '@/lib/precheck';
import { contactOpen } from '@/lib/contactWindow';
import { startOf } from '@/services/booking/startTime';
import { amountForArrived, arrivedOf } from '@/lib/arrivals';
import type { Prisma, PrismaClient } from '@prisma/client';
import prisma from '@/lib/db';
import { guestLinks } from '@/lib/bookingLink';
import { sendEmail, isEmailConfigured } from '@/lib/mailer';
import { localDateIn, safeTimeZone } from '@/lib/dayWindow';
import {
  langForCountry,
  guestBookingReceived,
  operatorNewBooking,
  guestBookingConfirmed,
  guestBookingCancelled,
  operatorBookingCancelled,
  guestReviewRequest,
  guestBookingReminder,
  guestCheckedIn,
  type BookingMailData,
  type RenderedMail,
  guestDepartureDelayed,
  guestMessageReceived,
  operatorMessageReceived,
  guestPrecheckPending,
  guestPrecheckUpdated,
  operatorPrecheckPending,
} from './emailTemplates';

export type OutboxEvent =
  | 'BOOKING_CREATED'
  | 'BOOKING_CONFIRMED'
  | 'BOOKING_CANCELLED'
  | 'REVIEW_REQUEST'
  | 'BOOKING_REMINDER' // ~24 h antes (lo programa el cron: services/notifications/reminders.ts)
  | 'PRECHECK_UPDATED' // el operador anotó el resultado del contacto previo (buceo)
  | 'PRECHECK_PENDING' // falta un día y nadie habló con el viajero
  | 'MESSAGE_RECEIVED' // mensaje nuevo en la conversación de la reserva
  | 'DEPARTURE_DELAYED' // el operador atrasó la salida
  | 'CHECKED_IN'; // comprobante al viajero en el momento del check-in
export type OutboxRecipient = 'GUEST' | 'OPERATOR';

export interface OutboxItem {
  event: OutboxEvent;
  recipientRole: OutboxRecipient;
  /** No enviar antes de este instante (p. ej. la valoración, después de que termina la actividad). */
  notBefore?: Date;
  /** Distingue un aviso repetido a propósito (p. ej. el comprobante cuando llega alguien más del grupo). */
  version?: string;
}

const MAX_ATTEMPTS = 5;
const LEASE_MS = 2 * 60_000; // tiempo que una fila queda "tomada" mientras se envía
const EXPIRE_AFTER_MS = 48 * 60 * 60_000; // un aviso de más de 48 h ya no sirve

type Db = Prisma.TransactionClient | PrismaClient;

export function dedupeKeyFor(bookingId: number, item: OutboxItem, channel = 'EMAIL'): string {
  return `${bookingId}:${item.event}:${item.recipientRole}:${channel}${item.version ? `:${item.version}` : ''}`;
}

// Segundos de espera antes del siguiente intento: 2, 4, 8, 16 min.
export function backoffMs(attempts: number): number {
  return Math.min(2 ** attempts, 16) * 60_000;
}

// Escribe los avisos. Usar dentro de la misma transacción que cambia la reserva.
export async function enqueueNotifications(db: Db, bookingId: number, items: OutboxItem[]): Promise<void> {
  if (items.length === 0) return;
  await db.notificationOutbox.createMany({
    data: items.map((item) => ({
      bookingId,
      event: item.event,
      recipientRole: item.recipientRole,
      channel: 'EMAIL' as const,
      dedupeKey: dedupeKeyFor(bookingId, item),
      ...(item.notBefore ? { nextAttemptAt: item.notBefore } : {}),
    })),
    skipDuplicates: true,
  });
}

/** Conversación de la reserva en el panel. Sin el panel nuevo configurado, el enlace del día. */
const messagesUrlFor = (code: string, fallback: string): string => {
  const panel = (process.env.PANEL_PUBLIC_URL ?? '').trim().replace(/\/+$/, '');
  return /^https?:\/\//.test(panel) ? `${panel}/mensagens/?reserva=${encodeURIComponent(code)}` : fallback;
};

// Panel del operador: el nuevo (PANEL_PUBLIC_URL), en el día de la reserva; sin él, el CMS detrás del Marketplace
// (MVP_PUBLIC_URL) o el propio CMS (CMS_PUBLIC_URL). El enlace no lleva datos del viajero.
export function operatorPanelUrl(mvpBase: string | null, day: string): string {
  const panel = (process.env.PANEL_PUBLIC_URL ?? '').trim().replace(/\/+$/, '');
  if (/^https?:\/\//.test(panel)) return `${panel}/operario/?data=${day}`;
  const base = mvpBase ?? ((process.env.CMS_PUBLIC_URL ?? '').trim().replace(/\/+$/, '') || null);
  if (!base) throw new Error('PANEL_PUBLIC_URL, MVP_PUBLIC_URL o CMS_PUBLIC_URL no configurada — no se puede armar el enlace del panel');
  return `${base}/cms/admin/bookings`;
}

async function loadMailData(bookingId: number): Promise<(BookingMailData & { status: string }) | null> {
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    include: {
      experience: {
        select: {
          title: true,
          meetingPoint: true,
          precheckRequired: true,
          operator: { select: { name: true, email: true, phone: true } },
          country: { select: { code: true, timezone: { select: { ianaName: true } }, defaultCurrency: { select: { code: true } } } },
        },
      },
      precheck: { select: { result: true, clearedGuests: true } },
    },
  });
  if (!booking || !booking.bookingCode) return null;

  const mvpBase = (process.env.MVP_PUBLIC_URL ?? '').trim().replace(/\/+$/, '') || null;
  // Todos los avisos dicen la hora a la que sale de verdad.
  const { delayedTo } = await startOf(booking);
  const links = guestLinks({ code: booking.bookingCode, email: booking.customerEmail, mvpBase });
  const phones = contactOpen({ status: booking.status, date: booking.date, delayedTo });
  const panelUrl = operatorPanelUrl(mvpBase, localDateIn(booking.date, safeTimeZone(booking.experience.country?.timezone.ianaName)));
  return {
    bookingCode: booking.bookingCode,
    experienceTitle: booking.experience.title,
    guestName: booking.customerName,
    guestEmail: booking.customerEmail,
    guests: booking.guests,
    date: delayedTo ?? booking.date,
    originalDate: delayedTo ? booking.date : null,
    timeZone: booking.experience.country?.timezone.ianaName ?? 'America/Sao_Paulo',
    operatorName: booking.experience.operator.name,
    operatorEmail: booking.experience.operator.email,
    meetingPoint: booking.experience.meetingPoint,
    reason: booking.cancelReason,
    cancelledAt: booking.cancelledAt,
    precheck: precheckView(booking),
    guestPhone: phones ? booking.customerPhone : null,
    operatorPhone: phones ? booking.experience.operator.phone ?? null : null,
    messagesUrl: messagesUrlFor(booking.bookingCode, panelUrl),
    voucherUrl: links.voucherUrl,
    reviewUrl: links.reviewUrl,
    panelUrl,
    confirmed: booking.status === 'CONFIRMED',
    lang: langForCountry(booking.experience.country?.code),
    checkedInAt: booking.checkedInAt,
    arrived: arrivedOf(booking),
    amountDue: amountForArrived(booking),
    currency: booking.experience.country?.defaultCurrency?.code ?? null,
    status: booking.status,
  };
}

function render(event: string, recipient: string, data: BookingMailData): RenderedMail {
  const key = `${event}:${recipient}`;
  switch (key) {
    case 'BOOKING_CREATED:GUEST':
      return guestBookingReceived(data);
    case 'BOOKING_CREATED:OPERATOR':
      return operatorNewBooking(data);
    case 'BOOKING_CONFIRMED:GUEST':
      return guestBookingConfirmed(data);
    case 'BOOKING_CANCELLED:GUEST':
      return guestBookingCancelled(data);
    case 'BOOKING_CANCELLED:OPERATOR':
      return operatorBookingCancelled(data);
    case 'REVIEW_REQUEST:GUEST':
      return guestReviewRequest(data);
    case 'BOOKING_REMINDER:GUEST':
      return guestBookingReminder(data);
    case 'PRECHECK_UPDATED:GUEST':
      return guestPrecheckUpdated(data);
    case 'PRECHECK_PENDING:GUEST':
      return guestPrecheckPending(data);
    case 'PRECHECK_PENDING:OPERATOR':
      return operatorPrecheckPending(data);
    case 'MESSAGE_RECEIVED:GUEST':
      return guestMessageReceived(data);
    case 'MESSAGE_RECEIVED:OPERATOR':
      return operatorMessageReceived(data);
    case 'DEPARTURE_DELAYED:GUEST':
      return guestDepartureDelayed(data);
    case 'CHECKED_IN:GUEST':
      return guestCheckedIn(data);
    default:
      throw new Error(`Aviso no soportado: ${key}`);
  }
}

export interface ProcessResult {
  sent: number;
  retried: number;
  failed: number;
  expired: number;
  skipped: 'email_not_configured' | null;
}

// Procesa avisos vencidos. `bookingId` limita el trabajo a una reserva (envío
// inmediato best-effort tras el cambio); sin él, procesa la cola completa (cron).
export async function processOutbox(opts: { limit?: number; bookingId?: number } = {}): Promise<ProcessResult> {
  const result: ProcessResult = { sent: 0, retried: 0, failed: 0, expired: 0, skipped: null };

  // Sin proveedor de correo los avisos esperan en cola (no se marcan enviados).
  if (!isEmailConfigured()) {
    console.warn('[outbox] RESEND_API_KEY no configurada — los avisos quedan en cola');
    result.skipped = 'email_not_configured';
    return result;
  }

  const now = new Date();
  const candidates = await prisma.notificationOutbox.findMany({
    where: {
      status: 'PENDING',
      nextAttemptAt: { lte: now },
      ...(opts.bookingId !== undefined ? { bookingId: opts.bookingId } : {}),
    },
    orderBy: { id: 'asc' },
    take: opts.limit ?? 25,
  });

  for (const row of candidates) {
    if (now.getTime() - row.createdAt.getTime() > EXPIRE_AFTER_MS) {
      await prisma.notificationOutbox.update({
        where: { id: row.id },
        data: { status: 'EXPIRED', lastError: 'Aviso vencido (más de 48 h en cola)' },
      });
      result.expired++;
      continue;
    }

    // Toma la fila: si otra ejecución ya la tomó, count === 0 y se omite.
    const claimed = await prisma.notificationOutbox.updateMany({
      where: { id: row.id, status: 'PENDING', nextAttemptAt: { lte: now } },
      data: { nextAttemptAt: new Date(now.getTime() + LEASE_MS), attempts: { increment: 1 } },
    });
    if (claimed.count === 0) continue;
    const attempt = row.attempts + 1;

    try {
      if (row.channel !== 'EMAIL') throw new Error(`Canal no implementado: ${row.channel}`);

      const data = await loadMailData(row.bookingId);
      if (!data) {
        await prisma.notificationOutbox.update({
          where: { id: row.id },
          data: { status: 'EXPIRED', lastError: 'La reserva ya no existe' },
        });
        result.expired++;
        continue;
      }

      // Un recordatorio ya no sirve si la reserva se canceló o si el viajero ya hizo el check-in.
      const unneeded = row.event === 'DEPARTURE_DELAYED' ? data.status === 'CANCELLED' : (row.event === 'BOOKING_REMINDER' || row.event === 'PRECHECK_PENDING') && (data.status === 'CANCELLED' || data.checkedInAt);
      if (unneeded) {
        await prisma.notificationOutbox.update({
          where: { id: row.id },
          data: { status: 'EXPIRED', lastError: data.status === 'CANCELLED' ? 'Reserva cancelada' : 'Check-in ya hecho' },
        });
        result.expired++;
        continue;
      }

      const mail = render(row.event, row.recipientRole, data);
      await sendEmail({
        to: mail.to,
        subject: mail.subject,
        html: mail.html,
      });
      await prisma.notificationOutbox.update({
        where: { id: row.id },
        data: { status: 'SENT', sentAt: new Date(), lastError: null },
      });
      result.sent++;
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      if (attempt >= MAX_ATTEMPTS) {
        await prisma.notificationOutbox.update({
          where: { id: row.id },
          data: { status: 'FAILED', lastError: message },
        });
        result.failed++;
      } else {
        await prisma.notificationOutbox.update({
          where: { id: row.id },
          data: { nextAttemptAt: new Date(Date.now() + backoffMs(attempt)), lastError: message },
        });
        result.retried++;
      }
      console.error(`[outbox] aviso ${row.id} (${row.event}/${row.recipientRole}) falló, intento ${attempt}:`, message);
    }
  }

  return result;
}

// Envío inmediato best-effort tras un cambio: nunca lanza ni retrasa más de
// `timeoutMs`; lo que no alcance a salir lo recoge el cron.
export async function flushForBooking(bookingId: number, timeoutMs = 4000): Promise<void> {
  try {
    await Promise.race([
      processOutbox({ bookingId, limit: 10 }),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  } catch (error) {
    console.error('[outbox] flushForBooking falló (lo recogerá el cron):', error);
  }
}

/** Lo mismo para varias reservas (una salida completa), una tras otra para no pasar el límite del proveedor de correo. */
export async function flushForBookings(ids: number[], timeoutMs = 6000): Promise<void> {
  const until = Date.now() + timeoutMs;
  for (const id of ids) {
    const left = until - Date.now();
    if (left <= 0) return; // el resto lo envía el cron
    await flushForBooking(id, left);
  }
}
