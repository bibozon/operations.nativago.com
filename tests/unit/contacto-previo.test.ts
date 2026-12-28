import { beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { state } from './fakes/db';
import { POST as internal } from '@/app/api/internal/bookings/route';
import { POST as book } from '@/app/api/catalog/bookings/route';
import { GET as detail } from '@/app/api/catalog/bookings/[code]/route';
import { performCheckIn } from '@/services/booking/checkin';
import { isDiving } from '@/services/catalog/divingRule';
import { createActivity, updateActivity } from '@/services/catalog/operatorActivities';
import { scheduleReminders } from '@/services/notifications/reminders';
import { guestBookingConfirmed, guestPrecheckPending, guestPrecheckUpdated, operatorPrecheckPending, type BookingMailData } from '@/services/notifications/emailTemplates';

const KEY = 'k'.repeat(40);
const H = 3_600_000;
const BR = { id: 'br', code: 'BR', defaultCurrency: { code: 'BRL' }, timezone: { ianaName: 'America/Sao_Paulo' } };
const post = (body: object) => internal(new NextRequest('http://cms.test/x', { method: 'POST', headers: { 'x-service-key': KEY }, body: JSON.stringify({ bookingCode: 'NG-DIVE', expectedOperatorId: 'op-A', actorUserId: 4, action: 'precheck', ...body }) }));
const dive = () => state.bookings[0];

beforeEach(() => {
  process.env.CMS_SERVICE_KEY = KEY;
  state.events = []; state.notifications = []; state.holds = []; state.availabilitySlots = []; state.audit = [];
  const experience = { title: 'Batismo de mergulho', operatorId: 'op-A', precheckRequired: true, requirements: 'Idade mínima: 10 anos', images: [], operator: { phone: '+55 22 99999-0000' }, country: BR };
  state.bookings = [{ id: 1, bookingCode: 'NG-DIVE', date: new Date(Date.now() + 20 * H), createdAt: new Date(Date.now() - 5 * H), guests: 5, status: 'CONFIRMED', checkedInAt: null, customerEmail: 'ana@x.com', experience }];
});

describe('contacto previo: el operador anota el resultado', () => {
  it('liberado para 4 de 5; corregirlo avisa otra vez; repetirlo no', async () => {
    expect(await (await post({ result: 'CLEARED', clearedGuests: 4 })).json()).toEqual({ ok: true, changed: true, status: 'cleared', clearedGuests: 4 });
    expect(await (await post({ result: 'CLEARED', clearedGuests: 4 })).json()).toMatchObject({ changed: false });
    expect(await (await post({ result: 'CLEARED', clearedGuests: 9 })).json()).toMatchObject({ clearedGuests: 5 }); // nunca más del grupo
    expect(await (await post({ result: 'NEEDS_DOCTOR' })).json()).toMatchObject({ status: 'needs_doctor', clearedGuests: 0 });
    expect(state.notifications.map((n: any) => n.event)).toEqual(['PRECHECK_UPDATED', 'PRECHECK_UPDATED', 'PRECHECK_UPDATED']);
    expect(Object.keys(dive().precheck).sort()).toEqual(['bookingId', 'clearedGuests', 'createdById', 'result']); // solo el resultado
  });
  it('ajena, sin exigencia, cancelada, con check-in, pasada o con un resultado inventado: no', async () => {
    const reason = async (extra: object = {}) => { const r = await post({ result: 'CLEARED', ...extra }); return [r.status, (await r.json()).reason]; };
    expect(await reason({ expectedOperatorId: 'op-B' })).toEqual([404, 'not_found']);
    expect(await reason({ result: 'asma' })).toEqual([400, 'invalid']);
    dive().experience.precheckRequired = false; expect(await reason()).toEqual([409, 'not_required']);
    dive().experience.precheckRequired = true; dive().status = 'CANCELLED'; expect(await reason()).toEqual([409, 'cancelled']);
    dive().status = 'CONFIRMED'; dive().checkedInAt = new Date(); expect(await reason()).toEqual([409, 'checked_in']);
    dive().checkedInAt = null; dive().date = new Date(Date.now() - H); expect(await reason()).toEqual([409, 'past']);
  });
  it('el viajero ve el estado y los requisitos en su reserva', async () => {
    const see = async () => (await (await detail(new NextRequest('http://cms.test/x?email=ana@x.com'), { params: Promise.resolve({ code: 'NG-DIVE' }) })).json()).precheck;
    expect(await see()).toEqual({ status: 'pending', clearedGuests: 0, requirements: 'Idade mínima: 10 anos' });
    await post({ result: 'CLEARED' });
    expect(await see()).toMatchObject({ status: 'cleared', clearedGuests: 5 });
    dive().experience.precheckRequired = false;
    expect(await see()).toBeNull();
  });
  it('sin visto bueno el check-in no se bloquea (decide el instructor), pero queda escrito', async () => {
    dive().date = new Date(Date.now() + H);
    expect(await performCheckIn({ bookingCode: 'NG-DIVE', actor: { role: 'PANEL_SERVICE', userId: 4 }, arrived: 3 })).toMatchObject({ ok: true, arrived: 3 });
    expect(state.events[0].reason).toBe('Llegaron 3 de 5. Sin visto bueno del contacto previo');
  });
  it('si declaró que cumple, el check-in no deja ninguna nota de falta', async () => {
    dive().date = new Date(Date.now() + H); dive().precheck = { result: 'DECLARED', clearedGuests: 5 };
    await performCheckIn({ bookingCode: 'NG-DIVE', actor: { role: 'PANEL_SERVICE', userId: 4 } });
    expect(state.events[0].reason).toBeNull();
  });
  it('a un día de la salida y sin contacto: aviso a los dos; con el resultado anotado, o recién reservada, no', async () => {
    const sent = async () => { state.notifications = []; await scheduleReminders(); return state.notifications.filter((n: any) => n.event === 'PRECHECK_PENDING').map((n: any) => n.recipientRole); };
    expect(await sent()).toEqual(['GUEST', 'OPERATOR']);
    dive().createdAt = new Date(); expect(await sent()).toEqual([]);
    dive().createdAt = new Date(Date.now() - 5 * H); await post({ result: 'CLEARED' }); expect(await sent()).toEqual([]);
    dive().precheck = { result: 'DECLARED', clearedGuests: 5 }; expect(await sent()).toEqual([]);
    dive().precheck = { result: 'QUESTION', clearedGuests: 0 }; expect(await sent()).toEqual(['GUEST', 'OPERATOR']);
  });
});

describe('reservar una actividad con contacto previo', () => {
  let ip = 0;
  const START = new Date(Date.now() + 48 * H);
  const exp = { id: 'exp-d', title: 'Batismo de mergulho', status: 'PUBLISHED', operatorId: 'op-A', capacity: 10, price: 300, durationMinutes: 60, precheckRequired: true, country: BR, operator: { name: 'Mar', email: 'o@x.com', phone: null }, category: { slug: 'buceo', depositRate: 0 } };
  const reserve = (extra: object) => book(new NextRequest('http://cms.test/x', { method: 'POST', headers: { 'x-forwarded-for': `10.9.${++ip}.1` }, body: JSON.stringify({ experienceId: exp.id, date: START.toISOString(), guests: 1, customerName: 'Ana', customerEmail: `b${ip}@x.com`, ...extra }) }));
  beforeEach(() => { state.bookings = []; state.experiences = [exp]; });

  it('exige WhatsApp y haber aceptado los requisitos; queda en el historial', async () => {
    const no = async (extra: object) => { const r = await reserve(extra); return [r.status, (await r.json()).code]; };
    expect(await no({})).toEqual([400, 'phone_required']);
    expect(await no({ customerPhone: '123' })).toEqual([400, 'phone_required']);
    expect(await no({ customerPhone: '(22) 99999-0000' })).toEqual([400, 'requirements_required']);
    expect((await reserve({ customerPhone: '(22) 99999-0000', acceptedRequirements: true })).status).toBe(201);
    expect(state.events[0].reason).toBe('Leyó los requisitos y declaró que los cumple');
    expect(state.bookings.at(-1).precheck).toMatchObject({ result: 'DECLARED', clearedGuests: 1 });
    // Con una duda reserva igual: nadie tiene que llamarlo, pregunta por los mensajes.
    expect((await reserve({ customerPhone: '(22) 99999-0000', acceptedRequirements: true, requirementsDoubt: true, date: new Date(+START + 6 * H).toISOString() })).status).toBe(201);
    expect(state.bookings.at(-1).precheck).toMatchObject({ result: 'QUESTION', clearedGuests: 0 });
  });
  it('las demás actividades siguen igual', async () => {
    state.experiences = [{ ...exp, precheckRequired: false }];
    expect((await reserve({})).status).toBe(201);
  });
});

describe('qué actividades lo exigen', () => {
  it('buceo con tanque; no el snorkel ni la «parada para mergulho» de un paseo', () => {
    for (const a of [{ title: 'Batismo de mergulho em Arraial' }, { title: 'Fun dive na Ilha' }, { title: 'Mergulho com cilindro' }, { title: 'Mergulho na Prainha', categorySlug: 'buceo' }]) expect(isDiving(a), a.title).toBe(true);
    for (const a of [{ title: 'Passeio de barco com parada para mergulho' }, { title: 'Mergulho de snorkel', categorySlug: 'buceo' }, { title: 'Trilha do Pontal' }]) expect(isDiving(a), a.title).toBe(false);
  });
  it('en buceo el operador no lo puede apagar; en otras decide él', async () => {
    state.operators = new Map([['opA', { id: 'opA', name: 'Mar', verificationStatus: 'APPROVED', countryId: 'BR', country: BR }]]);
    state.cities = [{ id: 'arr', name: 'Arraial', countryId: 'BR' }]; state.categories = [{ id: 'mar', name: 'Barco', slug: 'barco' }]; state.experiences = [];
    const base = { description: 'Uma descrição com mais de vinte letras.', price: 300, durationMinutes: 60, capacity: 6, cityId: 'arr', categoryId: 'mar', meetingPoint: null, upfrontCost: false };
    const by = { userId: 1, email: 'g@x.com', role: 'panel:manager' };
    const d = await createActivity('opA', { ...base, title: 'Batismo de mergulho', precheckRequired: false, requirements: ' Idade mínima: 10 anos ' }, by);
    if (!d.ok) throw new Error(d.error);
    expect(d.activity).toMatchObject({ precheckRequired: true, requirements: 'Idade mínima: 10 anos' });
    const off = await updateActivity('opA', d.activity.id, { precheckRequired: false }, by);
    expect(off.ok && off.activity.precheckRequired).toBe(true);
    const t = await createActivity('opA', { ...base, title: 'Voo de parapente', precheckRequired: true }, by);
    expect(t.ok && t.activity.precheckRequired).toBe(true);
    const s = await createActivity('opA', { ...base, title: 'Passeio de escuna' }, by);
    expect(s.ok && s.activity.precheckRequired).toBe(false);
  });
});

it('correos: quien declaró no tiene nada pendiente; quien duda va a los mensajes; ningún teléfono', () => {
  const d: BookingMailData = { bookingCode: 'NG-1', experienceTitle: 'Batismo', guestName: 'Ana', guestEmail: 'a@x.com', guests: 5, date: new Date(), timeZone: 'America/Sao_Paulo', operatorName: 'Mar', operatorEmail: 'o@x.com', meetingPoint: null, reason: null, voucherUrl: 'https://s/reserva', reviewUrl: 'https://s', panelUrl: 'https://p', messagesUrl: 'https://p/mensagens/?reserva=NG-1', lang: 'pt', precheck: { status: 'pending', clearedGuests: 0 }, guestPhone: null, operatorPhone: null };
  expect(guestBookingConfirmed(d).html).toContain('Tire a sua dúvida');
  expect(guestBookingConfirmed({ ...d, precheck: { status: 'declared', clearedGuests: 5 } }).html).toContain('formulário de saúde');
  expect(guestBookingConfirmed({ ...d, precheck: null }).html).not.toContain('formulário de saúde');
  expect(operatorPrecheckPending(d).html).toContain('https://p/mensagens/?reserva=NG-1');
  for (const m of [guestBookingConfirmed(d), guestPrecheckPending(d), operatorPrecheckPending(d)]) expect(m.html).not.toContain('wa.me');
  expect(guestPrecheckUpdated({ ...d, precheck: { status: 'cleared', clearedGuests: 4 } }).html).toContain('4 de 5 pessoas');
  expect(guestPrecheckUpdated({ ...d, precheck: { status: 'needs_doctor', clearedGuests: 0 } }).html).toContain('não envie à NativaGo');
});
