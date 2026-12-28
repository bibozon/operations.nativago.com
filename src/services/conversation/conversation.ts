// Conversación de una reserva entre el viajero y el operador, dentro de NativaGo. Única implementación: la usan el sitio
// (código + correo) y el servicio `messages` del panel (clave propia). Ninguno de los dos ve el teléfono ni el correo del otro.
import type { Prisma } from '@prisma/client';
import prisma from '@/lib/db';
import { contactOpen } from '@/lib/contactWindow';
import { startOf } from '@/services/booking/startTime';
import { enqueueNotifications, flushForBooking, type OutboxItem } from '@/services/notifications/outbox';
import { langForCountry } from '@/services/notifications/emailTemplates';
import { moderate } from './moderation';

export const MESSAGE_MAX = 1000;
/** Se puede escribir hasta 48 h después de la salida (algo olvidado en el barco). Cancelada: solo se lee. */
export const WRITE_AFTER_MS = 48 * 3_600_000;
/** Mensajes por persona y por hora en una reserva. */
export const HOURLY_LIMIT = 15;
/** Varios mensajes seguidos de la misma persona avisan una sola vez. */
const BURST_MS = 10 * 60_000;

export type Side = 'GUEST' | 'OPERATOR' | 'NATIVAGO';
export interface ThreadMessage { id: string; from: Side | 'SYSTEM'; text: string; at: Date; removed: boolean; mine: boolean }
export interface Thread { bookingCode: string; activity: string; customerName: string; startsAt: Date; status: string; canWrite: boolean; contactOpen: boolean; messages: ThreadMessage[] }
export type ConversationError = 'not_found' | 'closed' | 'empty' | 'too_long' | 'rate_limited';

/** Quién habla. El viajero se prueba con código + correo; el operador, con el operador de su sesión; null = NativaGo. */
export type Speaker = { side: 'GUEST'; email: string } | { side: 'OPERATOR'; operatorId: string; userId: number } | { side: 'NATIVAGO'; userId: number };

const protocolOf = (code: string) => `C-${code}`;
const include = {
  experience: { select: { title: true, operatorId: true, country: { select: { code: true } } } },
} satisfies Prisma.BookingInclude;

async function bookingFor(code: string, who: Speaker) {
  const b = await prisma.booking.findUnique({ where: { bookingCode: code }, include });
  if (!b) return null;
  // Lo ajeno responde igual que lo que no existe.
  if (who.side === 'GUEST' && b.customerEmail !== who.email) return null;
  if (who.side === 'OPERATOR' && b.experience.operatorId !== who.operatorId) return null;
  const { start, delayedTo } = await startOf(b);
  return { ...b, start, delayedTo };
}
type Found = NonNullable<Awaited<ReturnType<typeof bookingFor>>>;

const canWrite = (b: Found, now: number) => b.status !== 'CANCELLED' && now <= b.start.getTime() + WRITE_AFTER_MS;
const isMine = (m: { sender: string; authorId: number | null }, who: Speaker) => m.sender === who.side && (who.side === 'GUEST' || m.authorId === who.userId);

export async function readThread(code: string, who: Speaker, now = Date.now()): Promise<Thread | null> {
  const b = await bookingFor(code, who);
  if (!b) return null;
  const found = await prisma.supportCase.findUnique({ where: { protocol: protocolOf(code) }, include: { messages: { orderBy: { createdAt: 'asc' }, take: 300 } } });
  const messages = (found?.messages ?? []).filter((m) => !m.internal || who.side === 'NATIVAGO')
    .map((m): ThreadMessage => ({ id: m.id, from: m.sender as ThreadMessage['from'], text: m.body, at: m.createdAt, removed: m.body === '', mine: isMine(m, who) }));
  return { bookingCode: code, activity: b.experience.title, customerName: b.customerName, startsAt: b.start, status: b.status, canWrite: canWrite(b, now), contactOpen: contactOpen(b, now), messages };
}

export type PostResult = { ok: true; hidContact: boolean; outside: boolean; thread: Thread } | { ok: false; error: ConversationError };

export async function postMessage(code: string, who: Speaker, raw: unknown, now = Date.now()): Promise<PostResult> {
  const b = await bookingFor(code, who);
  if (!b) return { ok: false, error: 'not_found' };
  if (!canWrite(b, now)) return { ok: false, error: 'closed' };
  const clean = typeof raw === 'string' ? raw.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim() : '';
  if (!clean) return { ok: false, error: 'empty' };
  if (clean.length > MESSAGE_MAX) return { ok: false, error: 'too_long' };

  const lang = langForCountry(b.experience.country?.code);
  const m = moderate(clean, lang, { contactOpen: contactOpen(b, now) });
  const saved = await prisma.supportCase.upsert({
    where: { protocol: protocolOf(code) }, update: { status: 'OPEN' }, // y mueve updatedAt: la lista empieza por lo reciente
    create: { protocol: protocolOf(code), kind: 'BOOKING_CHAT', bookingId: b.id, name: b.customerName, email: b.customerEmail, lang },
    select: { id: true, firstReplyAt: true },
  });
  const recent = await prisma.supportMessage.findMany({ where: { caseId: saved.id, internal: false, createdAt: { gte: new Date(now - 3_600_000) } }, orderBy: { createdAt: 'desc' }, take: 60 });
  if (recent.filter((x) => x.sender === who.side).length >= HOURLY_LIMIT) return { ok: false, error: 'rate_limited' };

  await prisma.$transaction(async (tx) => {
    const created = await tx.supportMessage.create({ data: { caseId: saved.id, sender: who.side, authorId: who.side === 'GUEST' ? null : who.userId, body: m.text, createdAt: new Date(now) } });
    // Rastro para NativaGo: qué se intentó, nunca el número ni el correo.
    if (m.hidContact || m.outside) {
      const note = [m.hidContact && 'contato oculto na mensagem', m.outside && 'possível proposta de fechar por fora'].filter(Boolean).join('; ');
      await tx.supportMessage.create({ data: { caseId: saved.id, sender: 'SYSTEM', body: `${who.side === 'GUEST' ? 'Viajante' : who.side === 'OPERATOR' ? 'Operador' : 'NativaGo'}: ${note}`, internal: true, createdAt: new Date(now + 1) } });
    }
    if (who.side !== 'GUEST' && !saved.firstReplyAt) await tx.supportCase.update({ where: { id: saved.id }, data: { firstReplyAt: new Date(now) } });
    const last = recent[0];
    if (last?.sender === who.side && now - last.createdAt.getTime() < BURST_MS) return;
    const to: OutboxItem['recipientRole'][] = who.side === 'GUEST' ? ['OPERATOR'] : who.side === 'OPERATOR' ? ['GUEST'] : ['GUEST', 'OPERATOR'];
    await enqueueNotifications(tx, b.id, to.map((recipientRole) => ({ event: 'MESSAGE_RECEIVED' as const, recipientRole, version: created.id })));
  });
  await flushForBooking(b.id);
  return { ok: true, hidContact: m.hidContact, outside: m.outside, thread: (await readThread(code, who, now))! };
}

/** Cada quien borra lo suyo (p. ej. si escribió un dato de salud). Queda «mensaje borrado», sin el texto. */
export async function removeMessage(code: string, who: Speaker, messageId: string): Promise<Thread | null> {
  const b = await bookingFor(code, who);
  if (!b) return null;
  await prisma.supportMessage.updateMany({
    where: { id: messageId, case: { protocol: protocolOf(code) }, sender: who.side, ...(who.side === 'GUEST' ? {} : { authorId: who.userId }) },
    data: { body: '' },
  });
  return readThread(code, who);
}

export interface ConversationItem {
  bookingCode: string; customerName: string; activity: string; operatorId: string; startsAt: Date; guests: number; status: string;
  last: { from: string; text: string; at: Date } | null;
  /** El viajero escribió lo último y nadie le ha respondido. */
  waiting: boolean;
  /** Solo NativaGo: hubo un intento de pasar contacto o cerrar por fuera. */
  flagged?: boolean;
}

/** Conversaciones con mensajes, las que esperan respuesta primero. `operatorId` null = todas (NativaGo). */
export async function listConversations(operatorId: string | null, staff: boolean, limit = 100): Promise<ConversationItem[]> {
  const cases = await prisma.supportCase.findMany({
    where: { kind: 'BOOKING_CHAT', booking: { is: operatorId ? { experience: { operatorId } } : {} } },
    orderBy: { updatedAt: 'desc' }, take: limit,
    include: { booking: { include }, messages: { orderBy: { createdAt: 'desc' }, take: 20 } },
  });
  return cases.flatMap((c): ConversationItem[] => {
    const b = c.booking;
    if (!b?.bookingCode) return [];
    const last = c.messages.find((m) => !m.internal);
    return [{
      bookingCode: b.bookingCode, customerName: b.customerName, activity: b.experience.title, operatorId: b.experience.operatorId, startsAt: b.date, guests: b.guests, status: b.status,
      last: last ? { from: last.sender, text: last.body.slice(0, 140), at: last.createdAt } : null,
      waiting: last?.sender === 'GUEST' && last.body !== '' && b.status !== 'CANCELLED',
      ...(staff ? { flagged: c.messages.some((m) => m.internal) } : {}),
    }];
  }).sort((a, b) => Number(b.waiting) - Number(a.waiting) || Number(b.last?.at ?? 0) - Number(a.last?.at ?? 0));
}
