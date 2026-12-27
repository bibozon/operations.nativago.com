import { beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { state } from './fakes/db';
import { setAuth } from './fakes/requireRole';
import { POST as decide } from '@/app/api/internal/bookings/route';
import { POST as book } from '@/app/api/catalog/bookings/route';
import { POST as guestCancel } from '@/app/api/catalog/bookings/[code]/cancel/route';
import { POST as checkIn } from '@/app/api/internal/checkin/route';
import { GUEST_REASONS, OPERATOR_REASONS } from '@/services/booking/cancelReasons';
import { mayDecideBooking } from '@/services/booking/operatorDecision';
import { initialStatus } from '@/services/booking/transitions';
import { guestBookingConfirmed, operatorBookingCancelled, operatorNewBooking, type BookingMailData } from '@/services/notifications/emailTemplates';

const KEY = 'k'.repeat(40);
const H = 3_600_000;
const post = (body: unknown, key = KEY) => decide(new NextRequest('http://cms.test/api/internal/bookings', { method: 'POST', headers: { 'content-type': 'application/json', 'x-service-key': key }, body: JSON.stringify(body) }));
const base = { expectedOperatorId: 'op-A', actorUserId: 3 };
const at = (code: string) => state.bookings.find((b: any) => b.bookingCode === code);

beforeEach(() => {
  process.env.CMS_SERVICE_KEY = KEY;
  state.events = []; state.notifications = []; state.holds = []; state.availabilitySlots = [];
  state.operators = new Map();
  state.users = [{ id: 1, role: 'SUPERADMIN' }, { id: 3, role: 'OPERATOR_AGENCY' }];
  state.members = [{ id: 'm1', operatorId: 'op-A', userId: 3, role: 'ADMIN' }, { id: 'm2', operatorId: 'op-A', userId: 4, role: 'STAFF' }];
  const mk = (id: number, code: string, start: number, extra: any = {}) => ({ id, bookingCode: code, date: new Date(Date.now() + start), status: 'PENDING', checkedInAt: null, experience: { title: 'Barco', operatorId: 'op-A', operator: {} }, ...extra });
  state.bookings = [mk(1, 'NG-NEW', 30 * H), mk(2, 'NG-DONE', H, { status: 'CONFIRMED', checkedInAt: new Date() }), mk(3, 'NG-OLD', -3 * H), mk(4, 'NG-OFF', H, { status: 'CANCELLED' })];
});

describe('confirmar o cancelar (/api/internal/bookings)', () => {
  it('sin clave configurada no existe; clave errada 401; datos incompletos 400', async () => {
    expect((await post({ ...base, bookingCode: 'NG-NEW', action: 'confirm' }, 'x'.repeat(40))).status).toBe(401);
    expect((await post({ ...base, bookingCode: 'NG-NEW', action: 'borrar' })).status).toBe(400);
    delete process.env.CMS_SERVICE_KEY;
    expect((await post({ ...base, bookingCode: 'NG-NEW', action: 'confirm' })).status).toBe(404);
  });
  it('confirma una vez: historial con quién fue y un solo correo al viajero', async () => {
    expect(await (await post({ ...base, bookingCode: 'NG-NEW', action: 'confirm' })).json()).toEqual({ ok: true, changed: true, status: 'CONFIRMED' });
    expect(await (await post({ ...base, bookingCode: 'NG-NEW', action: 'confirm' })).json()).toEqual({ ok: true, changed: false, status: 'CONFIRMED' });
    expect(state.events).toHaveLength(1);
    expect(state.events[0]).toMatchObject({ fromStatus: 'PENDING', toStatus: 'CONFIRMED', actorRole: 'OPERATOR_AGENCY', actorUserId: 3 });
    expect(state.notifications.map((n: any) => `${n.event}:${n.recipientRole}`)).toEqual(['BOOKING_CONFIRMED:GUEST']);
  });
  it('cancelar exige motivo; al viajero le llega y, si cancela NativaGo, también al operador', async () => {
    expect((await post({ ...base, bookingCode: 'NG-NEW', action: 'cancel', reason: '  ' })).status).toBe(400);
    expect(at('NG-NEW').status).toBe('PENDING');
    expect((await post({ ...base, bookingCode: 'NG-NEW', action: 'cancel', reason: 'Mar  agitado' })).status).toBe(200);
    expect(at('NG-NEW')).toMatchObject({ status: 'CANCELLED', cancelReason: 'Mar agitado' });
    expect(state.notifications.map((n: any) => n.recipientRole)).toEqual(['GUEST']);
    state.notifications = []; at('NG-NEW').status = 'CONFIRMED';
    await post({ ...base, actorUserId: 1, bookingCode: 'NG-NEW', action: 'cancel', reason: 'Mar agitado' });
    expect(state.notifications.map((n: any) => n.recipientRole)).toEqual(['GUEST', 'OPERATOR']);
  });
  it('motivo de la lista: queda el código, quién y cuándo; el texto sale en el idioma del país', async () => {
    at('NG-NEW').experience.country = { code: 'BR' };
    const cancel = (extra: object) => post({ ...base, bookingCode: 'NG-NEW', action: 'cancel', ...extra });
    // «Autoridade» y «outro» piden decir cuál; un código inventado no pasa.
    for (const extra of [{ cancelCode: 'authority' }, { cancelCode: 'other', reason: 'a' }, { cancelCode: 'porque_sim', reason: 'Mar agitado' }]) expect((await cancel(extra)).status).toBe(400);
    expect((await cancel({ cancelCode: 'weather', reason: ' Vento  forte ' })).status).toBe(200);
    expect(at('NG-NEW')).toMatchObject({ cancelCode: 'weather', cancelReason: 'Mau tempo ou mar agitado: Vento forte', cancelledBy: 'OPERATOR' });
    expect(at('NG-NEW').cancelledAt).toBeInstanceOf(Date);
  });
  it('«no cumple los requisitos» descarta el texto: ahí podría ir un dato de salud', async () => {
    await post({ ...base, bookingCode: 'NG-NEW', action: 'cancel', cancelCode: 'traveler_unfit', reason: 'tem asma' });
    expect(JSON.stringify([at('NG-NEW'), state.events])).not.toContain('asma');
    expect(at('NG-NEW').cancelReason).toBe('El viajero no cumple los requisitos de la actividad');
    expect(JSON.stringify([OPERATOR_REASONS, GUEST_REASONS])).not.toMatch(/sa[uú]d|doen/i);
  });
  it('el viajero cancela con o sin motivo; el operador lo recibe', async () => {
    Object.assign(at('NG-NEW'), { customerEmail: 'ana@x.com' });
    const go = (body: object) => guestCancel(new NextRequest('http://cms.test/x', { method: 'POST', body: JSON.stringify({ email: 'ana@x.com', ...body }) }), { params: Promise.resolve({ code: 'NG-NEW' }) });
    expect((await go({ reasonCode: 'plans', reason: 'texto libre que se ignora' })).status).toBe(200);
    expect(at('NG-NEW')).toMatchObject({ status: 'CANCELLED', cancelCode: 'plans', cancelReason: 'Cambio de planes', cancelledBy: 'GUEST' });
    expect(state.notifications.map((n: any) => n.recipientRole)).toEqual(['GUEST', 'OPERATOR']);
    at('NG-NEW').status = 'CONFIRMED';
    expect((await go({ reasonCode: 'inventado' })).status).toBe(200);
    expect(at('NG-NEW')).toMatchObject({ cancelCode: null, cancelReason: null, cancelledBy: 'GUEST' });
    const mail = { bookingCode: 'NG-1', experienceTitle: 'Escuna', guestName: 'Ana', guestEmail: 'a@x.com', guests: 2, date: new Date(), timeZone: 'America/Sao_Paulo', operatorName: 'Mar', operatorEmail: 'o@x.com', meetingPoint: null, reason: 'Mudança de planos', voucherUrl: 'https://s', reviewUrl: 'https://s', panelUrl: 'https://p', lang: 'pt' } as BookingMailData;
    expect(operatorBookingCancelled(mail).html).toContain('Mudança de planos');
    expect(operatorBookingCancelled({ ...mail, reason: null }).html).not.toContain('Motivo');
    expect(operatorBookingCancelled(mail).subject).toContain('Reserva cancelada');
    expect(operatorBookingCancelled({ ...mail, date: new Date(Date.now() + 5 * H), cancelledAt: new Date() }).subject).toContain('última hora');
  });
  it('el viajero cancela hasta la hora de salida; no después, ni con check-in, ni lo ajeno', async () => {
    const go = async (code: string, email = 'ana@x.com') => { const r = await guestCancel(new NextRequest('http://cms.test/x', { method: 'POST', body: JSON.stringify({ email }) }), { params: Promise.resolve({ code }) }); return [r.status, (await r.json()).code]; };
    for (const b of state.bookings) b.customerEmail = 'ana@x.com';
    expect(await go('NG-NEW', 'otra@x.com')).toEqual([404, 'not_found']);
    expect(await go('NG-NADA')).toEqual([404, 'not_found']);
    expect(await go('NG-DONE')).toEqual([400, 'checked_in']);
    expect(await go('NG-OLD')).toEqual([400, 'too_late']);
    expect(await go('NG-OFF')).toEqual([400, 'already_cancelled']);
    at('NG-NEW').date = new Date(Date.now() + 5 * 60_000); // 5 minutos antes todavía puede
    expect((await go('NG-NEW'))[0]).toBe(200);
  });
  it('no toca lo ajeno, lo pasado, lo cancelado ni a quien ya hizo check-in', async () => {
    const go = async (bookingCode: string, action: string, extra = {}) => { const r = await post({ ...base, bookingCode, action, reason: 'Mar agitado', ...extra }); return [r.status, (await r.json()).reason]; };
    expect(await go('NG-NEW', 'cancel', { expectedOperatorId: 'op-B' })).toEqual([404, 'not_found']);
    expect(await go('NG-NADA', 'cancel')).toEqual([404, 'not_found']);
    expect(await go('NG-DONE', 'cancel')).toEqual([409, 'checked_in']);
    expect(await go('NG-OLD', 'cancel')).toEqual([409, 'past']);
    at('NG-OLD').date = new Date(Date.now() - 1.5 * H); // el barco esperó y no salió: todavía se puede cancelar
    expect((await go('NG-OLD', 'cancel'))[0]).toBe(200);
    state.events = [];
    expect(await go('NG-OFF', 'confirm')).toEqual([409, 'cancelled']);
    expect(state.events).toEqual([]);
  });
  it('check-in y cancelación a la vez: gana uno solo', async () => {
    at('NG-NEW').date = new Date(Date.now() + H);
    const [c, i] = await Promise.all([
      post({ ...base, bookingCode: 'NG-NEW', action: 'cancel', reason: 'Mar agitado' }),
      checkIn(new Request('http://cms.test/api/internal/checkin', { method: 'POST', headers: { 'content-type': 'application/json', 'x-service-key': KEY }, body: JSON.stringify({ ...base, bookingCode: 'NG-NEW' }) }) as any),
    ]);
    const b = at('NG-NEW');
    expect(Boolean(b.checkedInAt) && b.status === 'CANCELLED').toBe(false);
    expect(state.events).toHaveLength(1);
    expect([c.status, i.status]).toContain(200);
  });
  it('en las pantallas del CMS decide el gerente de ese operador o NativaGo, no el operário', async () => {
    setAuth(null);
    expect(await mayDecideBooking({ role: 'OPERATOR_AGENCY', userId: 3, operatorId: 'op-A' }, 'op-A')).toBe(true);
    expect(await mayDecideBooking({ role: 'OPERATOR_AGENCY', userId: 4, operatorId: 'op-A' }, 'op-A')).toBe(false);
    expect(await mayDecideBooking({ role: 'OPERATOR_AGENCY', userId: 3, operatorId: 'op-A' }, 'op-B')).toBe(false);
    expect(await mayDecideBooking({ role: 'SUPPORT', userId: 9 }, 'op-B')).toBe(true);
  });
});

it('el correo de confirmación dice a qué hora llegar y cuándo cierra el check-in', () => {
  const html = guestBookingConfirmed({ bookingCode: 'NG-1', experienceTitle: 'Escuna', guestName: 'Ana', guestEmail: 'a@x.com', guests: 2, date: new Date('2026-12-28T12:00:00Z'), timeZone: 'America/Sao_Paulo', operatorName: 'Mar', operatorEmail: 'o@x.com', meetingPoint: null, reason: null, voucherUrl: 'https://s', reviewUrl: 'https://s', panelUrl: 'https://p', lang: 'pt' }).html;
  expect(html).toContain('Chegue às 08:30.');
  expect(html).toContain('fecha às 09:15');
});

describe('estado con el que nace una reserva', () => {
  const START = new Date(Date.now() + 48 * H);
  const exp = { id: 'exp-x', title: 'Escuna', status: 'PUBLISHED', operatorId: 'op-A', capacity: 10, price: 100, durationMinutes: 60, country: { id: 'br', code: 'BR', defaultCurrency: { code: 'BRL' }, timezone: { ianaName: 'America/Sao_Paulo' } }, operator: { name: 'Mar', email: 'o@x.com', phone: null }, category: { slug: 'barco', depositRate: 0 } };
  let ip = 0;
  const reserve = async () => (await book(new NextRequest('http://cms.test/api/catalog/bookings', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.7.${++ip}.1` }, body: JSON.stringify({ experienceId: exp.id, date: START.toISOString(), guests: 2, customerName: 'Ana', customerEmail: `a${ip}@x.com` }) }))).json();
  beforeEach(() => { state.bookings = []; state.experiences = [exp]; });

  it('con horario publicado nace confirmada: un correo al viajero («confirmada») y uno al operador', async () => {
    const day = new Date(START); day.setUTCHours(3, 0, 0, 0); if (day > START) day.setUTCDate(day.getUTCDate() - 1);
    state.availabilitySlots = [{ id: 's1', experienceId: exp.id, date: day, startTime: START, capacity: 10 }];
    expect((await reserve()).status).toBe('CONFIRMED');
    expect(state.events[0]).toMatchObject({ type: 'CREATED', toStatus: 'CONFIRMED' });
    expect(state.notifications.map((n: any) => `${n.event}:${n.recipientRole}`)).toEqual(['BOOKING_CONFIRMED:GUEST', 'BOOKING_CREATED:OPERATOR']);
  });
  it('sin horarios espera al operador; con anticipo por pagar también', async () => {
    expect((await reserve()).status).toBe('PENDING');
    expect(state.notifications.map((n: any) => n.event)).toEqual(['BOOKING_CREATED', 'BOOKING_CREATED']);
    expect(initialStatus('published', 15)).toBe('PENDING');
  });
  it('el correo al operador pide responder solo si hace falta', () => {
    const d = { bookingCode: 'NG-1', experienceTitle: 'Escuna', guestName: 'Ana', guestEmail: 'a@x.com', guests: 2, date: START, timeZone: 'America/Sao_Paulo', operatorName: 'Mar', operatorEmail: 'o@x.com', meetingPoint: null, reason: null, voucherUrl: 'https://s', reviewUrl: 'https://s', panelUrl: 'https://p', lang: 'pt' } as BookingMailData;
    expect(operatorNewBooking({ ...d, confirmed: true }).html).toContain('já está confirmada');
    expect(operatorNewBooking({ ...d, confirmed: true }).html).not.toContain('esperando a sua resposta');
    expect(operatorNewBooking(d).html).toContain('esperando a sua resposta');
  });
});
