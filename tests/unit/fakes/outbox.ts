// Cola de correos simulada: guarda los eventos en memoria, no envía nada.
import { state } from './db';
export type OutboxItem = { event: string; recipientRole: string };
export async function enqueueNotifications(_tx: unknown, bookingId: number, items: OutboxItem[]) { state.notifications.push(...items.map((i) => ({ bookingId, ...i }))); }
export async function flushForBooking() {}
export async function flushForBookings() {}
