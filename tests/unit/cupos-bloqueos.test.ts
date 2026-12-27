import { beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { state } from './fakes/db';
import { dayWindowIn, safeTimeZone } from '@/lib/dayWindow';
import { parseHoldInput } from '@/services/availability/holds';
import { POST as book } from '@/app/api/catalog/bookings/route';
import { DELETE as delHold, GET as listHold, POST as postHold } from '@/app/api/internal/holds/route';

const KEY = 'h'.repeat(40);
const SP = 'America/Sao_Paulo';
/** 27-dic-2026 22:00 en São Paulo = 28-dic 01:00 UTC. */
const NIGHT = '2026-12-28T01:00:00.000Z';
const MORNING = '2026-12-27T12:00:00.000Z'; // 27-dic 09:00 en São Paulo
let ip = 0;

const experience = {
  id: 'exp-escuna', title: 'Passeio de escuna', status: 'PUBLISHED', operatorId: 'op-A', capacity: 10, price: 100, durationMinutes: 180,
  country: { id: 'br', code: 'BR', defaultCurrency: { code: 'BRL' }, timezone: { ianaName: SP } },
  operator: { name: 'Mar Azul', email: 'op@x.com', phone: null }, category: { slug: 'barco', depositRate: 0 },
};
const reserve = (date: string, guests: number) => book(new NextRequest('http://cms.test/api/catalog/bookings', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.1.${++ip}.1` },
  body: JSON.stringify({ experienceId: experience.id, date, guests, customerName: 'Ana Souza', customerEmail: `ana${ip}@x.com` }),
}));
const holdReq = (method: 'GET' | 'POST' | 'DELETE', query = '', body?: unknown, key = KEY) => new NextRequest(`http://cms.test/api/internal/holds${query}`, {
  method, headers: { 'content-type': 'application/json', 'x-service-key': key }, body: body === undefined ? undefined : JSON.stringify(body),
});

beforeEach(() => {
  process.env.CMS_HOLDS_SERVICE_KEY = KEY;
  process.env.CMS_CAPACITY_HOLDS = 'on';
  state.bookings = [];
  state.events = [];
  state.notifications = [];
  state.holds = [];
  state.availabilitySlots = [];
  state.experiences = [experience, { ...experience, id: 'exp-outro', operatorId: 'op-B', title: 'De outro operador' }];
});

describe('día local de la actividad (no el día UTC del servidor)', () => {
  it('22:00 en São Paulo pertenece al día 27 local, aunque en UTC ya sea 28', () => {
    const w = dayWindowIn(new Date(NIGHT), SP);
    expect(w.start.toISOString()).toBe('2026-12-27T03:00:00.000Z');
    expect(w.end.toISOString()).toBe('2026-12-28T03:00:00.000Z');
    expect(dayWindowIn(new Date(MORNING), SP)).toEqual(w);
  });
  it('funciona con horario de verano (día de 23 h) y fin de mes; zona inválida → la del piloto', () => {
    const ny = dayWindowIn(new Date('2026-03-08T15:00:00Z'), 'America/New_York');
    expect(ny.end.getTime() - ny.start.getTime()).toBe(23 * 3_600_000);
    expect(dayWindowIn(new Date('2026-12-31T20:00:00Z'), SP).end.toISOString()).toBe('2027-01-01T03:00:00.000Z');
    expect(safeTimeZone('Marte/Olympus')).toBe(SP);
    expect(safeTimeZone(null)).toBe(SP);
  });
});

describe('cupo con bloqueos de ventas externas (POST /api/catalog/bookings)', () => {
  it('una reserva de la mañana y otra de la noche del mismo día local comparten el cupo', async () => {
    expect((await reserve(MORNING, 6)).status).toBe(201);
    const late = await reserve(NIGHT, 5);
    expect(late.status).toBe(409);
    expect((await late.json()).error).toContain('Quedan 4');
  });
  it('los lugares bloqueados (vendidos por WhatsApp u otra plataforma) se descuentan del cupo', async () => {
    state.holds.push({ id: 'h1', experienceId: experience.id, startsAt: new Date(MORNING), endsAt: new Date('2026-12-27T15:00:00Z'), spots: 7, source: 'MANUAL' });
    expect((await reserve(NIGHT, 4)).status).toBe(409);
    expect((await reserve(NIGHT, 3)).status).toBe(201);
    expect((await reserve(MORNING, 1)).status).toBe(409);
  });
  it('un bloqueo de otro día o de otra actividad no cuenta', async () => {
    state.holds.push(
      { id: 'h2', experienceId: experience.id, startsAt: new Date('2026-12-28T12:00:00Z'), endsAt: new Date('2026-12-28T15:00:00Z'), spots: 10, source: 'MANUAL' },
      { id: 'h3', experienceId: 'exp-outro', startsAt: new Date(MORNING), endsAt: new Date('2026-12-27T15:00:00Z'), spots: 10, source: 'MANUAL' },
    );
    expect((await reserve(MORNING, 10)).status).toBe(201);
  });
  it('sin CMS_CAPACITY_HOLDS=on la tabla no se consulta: los bloqueos no cuentan y la ruta interna no existe', async () => {
    delete process.env.CMS_CAPACITY_HOLDS;
    state.holds.push({ id: 'h9', experienceId: experience.id, startsAt: new Date(MORNING), endsAt: new Date('2026-12-27T15:00:00Z'), spots: 10, source: 'MANUAL' });
    expect((await reserve(MORNING, 10)).status).toBe(201);
    expect((await postHold(holdReq('POST', '', {}))).status).toBe(404);
  });
  it('sin cupo configurado (capacity 0 y sin AvailabilitySlot) sigue sin límite', async () => {
    state.experiences[0] = { ...experience, capacity: 0 };
    state.holds.push({ id: 'h4', experienceId: experience.id, startsAt: new Date(MORNING), endsAt: new Date('2026-12-27T15:00:00Z'), spots: 50, source: 'MANUAL' });
    expect((await reserve(MORNING, 20)).status).toBe(201);
  });
});

describe('cada salida tiene su propio cupo (dos horarios el mismo día)', () => {
  const EVENING = '2026-12-27T17:00:00.000Z'; // 14:00 en São Paulo
  const day = new Date('2026-12-27T03:00:00Z');
  beforeEach(() => {
    state.availabilitySlots = [MORNING, EVENING].map((t, i) => ({ id: `s${i}`, experienceId: experience.id, date: day, startTime: new Date(t), capacity: 10 }));
  });
  it('20 lugares en el día no son 20 a las 9:00', async () => {
    expect((await reserve(MORNING, 8)).status).toBe(201);
    const over = await reserve(MORNING, 3);
    expect(over.status).toBe(409);
    expect((await over.json()).error).toContain('Quedan 2');
    expect((await reserve(EVENING, 10)).status).toBe(201);
    expect((await reserve(MORNING, 2)).status).toBe(201);
  });
  it('una venta externa de la mañana no quita lugares en la tarde', async () => {
    state.holds.push({ id: 'h5', experienceId: experience.id, startsAt: new Date(MORNING), endsAt: new Date('2026-12-27T15:00:00Z'), spots: 9, source: 'MANUAL' });
    expect((await reserve(MORNING, 2)).status).toBe(409);
    expect((await reserve(EVENING, 10)).status).toBe(201);
  });
  it('quien publica horarios vende solo esas salidas: ni otra hora, ni otro día, ni cuando se le acaban', async () => {
    const wrong = await reserve('2026-12-27T14:30:00.000Z', 1);
    expect([wrong.status, (await wrong.json()).code]).toEqual([409, 'no_departure']);
    expect((await reserve('2027-02-10T12:00:00.000Z', 1)).status).toBe(409);
  });
  it('quien nunca publicó sigue vendiendo cualquier hora con el cupo del día', async () => {
    state.availabilitySlots = [];
    expect((await reserve('2026-12-27T14:30:00.000Z', 10)).status).toBe(201);
    expect((await reserve(MORNING, 1)).status).toBe(409);
  });
});

describe('/api/internal/holds', () => {
  const future = new Date(Date.now() + 3 * 86_400_000).toISOString();
  it('sin clave configurada no existe (404); clave equivocada 401', async () => {
    delete process.env.CMS_HOLDS_SERVICE_KEY;
    expect((await postHold(holdReq('POST', '', {}))).status).toBe(404);
    process.env.CMS_HOLDS_SERVICE_KEY = KEY;
    expect((await postHold(holdReq('POST', '', {}, 'x'.repeat(40)))).status).toBe(401);
  });
  it('crea un bloqueo MANUAL con la duración de la actividad y devuelve cómo queda el día', async () => {
    const res = await postHold(holdReq('POST', '', { operatorId: 'op-A', createdById: 7, experienceId: experience.id, startsAt: future, spots: 3, note: ' Vendido por WhatsApp ' }));
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(body.hold).toMatchObject({ experienceTitle: 'Passeio de escuna', spots: 3, source: 'MANUAL', note: 'Vendido por WhatsApp' });
    expect(new Date(body.hold.endsAt).getTime() - new Date(body.hold.startsAt).getTime()).toBe(180 * 60_000);
    expect(body.day).toEqual({ capacity: 10, booked: 0, held: 3, remaining: 7, overbooked: false });
    expect(state.holds[0].createdById).toBe(7);
  });
  it('avisa si el día queda sobrevendido (la venta externa ya ocurrió: se guarda igual)', async () => {
    const start = future;
    expect((await reserve(start, 8)).status).toBe(201);
    const body = await (await postHold(holdReq('POST', '', { operatorId: 'op-A', experienceId: experience.id, startsAt: start, spots: 5 }))).json();
    expect(body.day).toMatchObject({ booked: 8, held: 5, remaining: 0, overbooked: true });
  });
  it('actividad de otro operador → 404; datos inválidos → 400; en el pasado → 400', async () => {
    expect((await postHold(holdReq('POST', '', { operatorId: 'op-A', experienceId: 'exp-outro', startsAt: future, spots: 1 }))).status).toBe(404);
    expect((await postHold(holdReq('POST', '', { operatorId: 'op-A', experienceId: experience.id, startsAt: future, spots: 0 }))).status).toBe(400);
    expect((await postHold(holdReq('POST', '', { operatorId: 'op-A', experienceId: experience.id, startsAt: future, endsAt: future, spots: 1 }))).status).toBe(400);
    const past = await postHold(holdReq('POST', '', { operatorId: 'op-A', experienceId: experience.id, startsAt: '2020-01-01T10:00:00Z', spots: 1 }));
    expect([past.status, (await past.json()).error]).toEqual([400, 'in_past']);
  });
  it('lista solo los del operador y borra solo los propios MANUAL', async () => {
    await postHold(holdReq('POST', '', { operatorId: 'op-A', experienceId: experience.id, startsAt: future, spots: 2 }));
    state.holds.push({ id: 'h-ical', experienceId: experience.id, startsAt: new Date(future), endsAt: new Date(Date.parse(future) + 3_600_000), spots: 1, source: 'ICAL', note: null });
    state.holds.push({ id: 'h-otro', experienceId: 'exp-outro', startsAt: new Date(future), endsAt: new Date(Date.parse(future) + 3_600_000), spots: 1, source: 'MANUAL', note: null });
    const from = new Date().toISOString();
    const to = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const list = await (await listHold(holdReq('GET', `?operatorId=op-A&from=${from}&to=${to}`))).json();
    expect(list.holds.map((h: { id: string }) => h.id).sort()).toEqual(['h-ical', state.holds[0].id].sort());
    expect((await delHold(holdReq('DELETE', `?operatorId=op-A&id=h-otro`))).status).toBe(404);
    expect((await delHold(holdReq('DELETE', `?operatorId=op-A&id=h-ical`))).status).toBe(404);
    expect((await delHold(holdReq('DELETE', `?operatorId=op-A&id=${state.holds[0].id}`))).status).toBe(200);
    expect((await listHold(holdReq('GET', `?operatorId=op-A&from=${from}&to=${new Date(Date.now() + 500 * 86_400_000).toISOString()}`))).status).toBe(400);
  });
  it('validación pura del bloqueo', () => {
    expect(parseHoldInput({ experienceId: 'e', startsAt: 'no', spots: 1 }).ok).toBe(false);
    expect(parseHoldInput({ experienceId: 'e', startsAt: '2027-01-01T10:00:00Z', endsAt: '2027-01-02T11:00:00Z', spots: 1 }).ok).toBe(false); // > 24 h
    expect(parseHoldInput({ experienceId: 'e', startsAt: '2027-01-01T10:00:00Z', spots: 51 }).ok).toBe(false);
  });
});
