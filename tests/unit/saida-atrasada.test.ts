import { beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { state } from './fakes/db';
import { POST as internal } from '@/app/api/internal/bookings/route';
import { GET as detail } from '@/app/api/catalog/bookings/[code]/route';
import { performCheckIn } from '@/services/booking/checkin';
import { cancelByGuest } from '@/services/booking/guestCancellation';
import { guestDepartureDelayed, type BookingMailData } from '@/services/notifications/emailTemplates';

const KEY = 'k'.repeat(40);
const MIN = 60_000, H = 60 * MIN;
const START = Math.floor(Date.now() / MIN) * MIN + H; // sale en una hora
const post = (over: object = {}) => internal(new NextRequest('http://cms.test/x', { method: 'POST', headers: { 'content-type': 'application/json', 'x-service-key': KEY }, body: JSON.stringify({ bookingCode: 'NG-1', expectedOperatorId: 'op-A', actorUserId: 3, action: 'delay', minutes: 60, ...over }) }));
const code = async (over: object = {}) => { const r = await post(over); const b = await r.json(); return [r.status, b.reason ?? b.changed, b.notified]; };
const slot = () => state.availabilitySlots[0];

beforeEach(() => {
  process.env.CMS_SERVICE_KEY = KEY;
  state.events = []; state.notifications = []; state.operators = new Map(); state.users = [{ id: 3, role: 'OPERATOR_AGENCY' }]; state.delayReads = false;
  const experience = { title: 'Escuna', operatorId: 'op-A', operator: { phone: null }, images: [], country: { timezone: { ianaName: 'America/Sao_Paulo' } } };
  const mk = (id: number, extra: object = {}) => ({ id, bookingCode: `NG-${id}`, experienceId: 'e1', customerEmail: 'ana@x.com', date: new Date(START + 20_000), guests: 2, status: 'CONFIRMED', checkedInAt: null, experience, ...extra });
  // 1 y 2 van en la misma salida; 3 está cancelada; 4 sale a otra hora; 5 no tiene horario publicado.
  state.bookings = [mk(1), mk(2), mk(3, { status: 'CANCELLED' }), mk(4, { date: new Date(START + 5 * H) }), mk(5, { experienceId: 'e2' })];
  state.availabilitySlots = [{ id: 's1', experienceId: 'e1', startTime: new Date(START), date: new Date(START), capacity: 10, delayedTo: null }, { id: 's2', experienceId: 'e1', startTime: new Date(START + 5 * H), date: new Date(START), capacity: 10, delayedTo: null }];
});

describe('saída atrasada', () => {
  it('mueve la salida completa una vez, avisa a cada viajero activo y deja quién lo hizo', async () => {
    expect(await code()).toEqual([200, true, 2]);
    expect(+slot().delayedTo).toBe(START + H);
    expect(state.notifications.map((n: any) => `${n.bookingId}:${n.event}:${n.version}`)).toEqual(['1:DEPARTURE_DELAYED:60', '2:DEPARTURE_DELAYED:60']);
    expect(state.events).toHaveLength(2);
    expect(state.events[0]).toMatchObject({ actorUserId: 3, fromStatus: 'CONFIRMED', toStatus: 'CONFIRMED' });
    expect(await code({ bookingCode: 'NG-2' })).toEqual([200, false, 0]); // repetir no avisa otra vez
    expect(state.availabilitySlots[1].delayedTo).toBeNull();
  });
  it('solo hacia adelante, en pasos de 5 min y hasta 4 h', async () => {
    await code();
    expect(await code({ minutes: 30 })).toEqual([400, 'invalid_delay', undefined]);
    expect(await code({ minutes: 90 })).toEqual([200, true, 2]);
    for (const minutes of [0, -30, 7, 245, 'x']) expect((await code({ minutes }))[1], String(minutes)).toBe('invalid_delay');
  });
  it('reserva ajena 404; sin horario publicado, demasiado pronto o ya cerrada: 409', async () => {
    expect(await code({ expectedOperatorId: 'op-B' })).toEqual([404, 'not_found', undefined]);
    expect(await code({ bookingCode: 'NG-5' })).toEqual([409, 'no_departure', undefined]);
    const move = (ms: number) => { slot().startTime = new Date(START + ms); state.bookings[0].date = new Date(START + ms); };
    move(30 * H); expect(await code()).toEqual([409, 'delay_too_early', undefined]);
    move(-2 * H); expect(await code({ minutes: 240 })).toEqual([409, 'past', undefined]);
  });
  it('el check-in abre como antes y cierra 15 min después de la hora nueva', async () => {
    const at = (now: number) => performCheckIn({ bookingCode: 'NG-1', actor: { role: 'PANEL_SERVICE', userId: 4 }, now });
    expect(await at(START + H)).toMatchObject({ ok: false, reason: 'expired' });
    await code();
    expect(await at(START + H + 16 * MIN)).toMatchObject({ ok: false, reason: 'expired' });
    expect(await at(START - 2 * H)).toMatchObject({ ok: false, reason: 'too_early' });
    expect(await at(START - H)).toMatchObject({ ok: true });
  });
  it('el viajero puede cancelar hasta la hora nueva y el sitio la recibe', async () => {
    await code();
    const res = await detail(new NextRequest('http://cms.test/x?email=ana@x.com'), { params: Promise.resolve({ code: 'NG-1' }) });
    const body = await res.json();
    expect([Date.parse(body.delayedTo), Date.parse(body.date)]).toEqual([START + H, START + 20_000]);
    expect(await cancelByGuest({ bookingCode: 'NG-1', email: 'ana@x.com', now: START + H - MIN })).toEqual({ ok: true });
    expect(await cancelByGuest({ bookingCode: 'NG-2', email: 'ana@x.com', now: START + H })).toEqual({ ok: false, reason: 'too_late' });
  });
  it('el correo dice primero la hora nueva y que el QR sigue sirviendo', () => {
    const d = { lang: 'pt', guestName: 'Ana', guestEmail: 'a@x.com', experienceTitle: 'Escuna', date: new Date('2027-01-10T13:00:00Z'), originalDate: new Date('2027-01-10T12:00:00Z'), timeZone: 'America/Sao_Paulo', voucherUrl: 'https://s.test/r', operatorPhone: '(22) 99999-0000' } as BookingMailData;
    const m = guestDepartureDelayed(d);
    expect(m.subject).toBe('Novo horário: 10:00 — Escuna');
    for (const t of ['(antes, 09:00)', 'Chegue às 09:30', 'fecha às 10:15', 'QR continua valendo', 'wa.me/5522999990000']) expect(m.html).toContain(t);
    expect(guestDepartureDelayed({ ...d, checkedInAt: new Date() }).html).not.toContain('Chegue às');
  });
});
