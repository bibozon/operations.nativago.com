import { beforeEach, describe, expect, it, vi } from 'vitest';
import { state } from './fakes/db';

// Esta prueba usa la cola REAL (las demás usan el doble de tests/unit/fakes/outbox.ts).
vi.unmock('@/services/notifications/outbox');
const sent: { to: string; subject: string }[] = [];
vi.mock('@/lib/mailer', () => ({ isEmailConfigured: () => true, sendEmail: async (m: any) => { sent.push(m); } }));
const { enqueueNotifications, processOutbox } = await import('@/services/notifications/outbox');

const exp = { title: 'Barco', meetingPoint: 'Cais', operator: { name: 'Mar Azul', email: 'op@x.com' }, country: { code: 'BR', timezone: { ianaName: 'America/Sao_Paulo' } } };
beforeEach(() => {
  sent.length = 0;
  state.outbox = [];
  process.env.GUEST_SITE_URL = 'https://site.test';
  process.env.CMS_PUBLIC_URL = 'https://cms.test';
  state.bookings = [
    { id: 1, bookingCode: 'NG-1', customerEmail: 'ana@x.com', customerName: 'Ana', guests: 2, date: new Date(Date.now() + 20 * 3_600_000), status: 'CONFIRMED', checkedInAt: null, cancelReason: null, experience: exp },
    { id: 2, bookingCode: 'NG-2', customerEmail: 'bia@x.com', customerName: 'Bia', guests: 1, date: new Date(Date.now() + 20 * 3_600_000), status: 'CANCELLED', checkedInAt: null, cancelReason: null, experience: exp },
  ];
});

describe('cola de avisos', () => {
  it('envía el recordatorio una sola vez y descarta el de una reserva cancelada', async () => {
    await enqueueNotifications({ notificationOutbox: (await import('./fakes/db')).default.notificationOutbox } as any, 1, [{ event: 'BOOKING_REMINDER', recipientRole: 'GUEST' }]);
    await enqueueNotifications((await import('./fakes/db')).default, 1, [{ event: 'BOOKING_REMINDER', recipientRole: 'GUEST' }]);
    await enqueueNotifications((await import('./fakes/db')).default, 2, [{ event: 'BOOKING_REMINDER', recipientRole: 'GUEST' }]);
    expect(state.outbox).toHaveLength(2);
    const r = await processOutbox();
    expect(r).toMatchObject({ sent: 1, expired: 1 });
    expect(sent.map((m) => m.to)).toEqual(['ana@x.com']);
    expect(state.outbox.find((x: any) => x.bookingId === 2)).toMatchObject({ status: 'EXPIRED', lastError: 'Reserva cancelada' });
  });
  it('un aviso con notBefore espera', async () => {
    const db = (await import('./fakes/db')).default;
    await enqueueNotifications(db, 1, [{ event: 'REVIEW_REQUEST', recipientRole: 'GUEST', notBefore: new Date(Date.now() + 3_600_000) }]);
    expect(await processOutbox()).toMatchObject({ sent: 0 });
    state.outbox[0].nextAttemptAt = new Date(Date.now() - 1);
    expect(await processOutbox()).toMatchObject({ sent: 1 });
  });
});
