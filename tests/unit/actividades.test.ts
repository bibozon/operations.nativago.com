import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { state } from './fakes/db';

const put = vi.fn(async (path: string) => ({ url: `https://blob.test/${path}` }));
vi.mock('@vercel/blob', () => ({ put: (path: string) => put(path) }));

const { parseActivityInput, listActivities, createActivity, updateActivity, addPhoto, setPhotos, listSlots, addSlot, removeSlot, removeSlotsFrom, repeatDates } = await import('@/services/catalog/operatorActivities');
const { isDivingCourse } = await import('@/services/catalog/divingRule');
const { sniffPhotoType, uploadPhoto } = await import('@/lib/photo');
const { localInstantIn, localDayStartIn } = await import('@/lib/dayWindow');
const list = await import('@/app/api/internal/activities/route');
const slotsRoute = await import('@/app/api/internal/activities/slots/route');
const photosRoute = await import('@/app/api/internal/activities/photos/route');

const BR = { defaultCurrency: { code: 'BRL' }, timezone: { ianaName: 'America/Sao_Paulo' } };
const ACTOR = { userId: 10, email: 'ger@x.com', role: 'panel:manager' };
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]);
const GOOD = { title: 'Passeio de barco', description: 'Passeio de barco por 12 praias de Búzios, com parada para mergulho.', price: '180,00'.replace(',', '.'), durationMinutes: 180, capacity: 12, cityId: 'buz', categoryId: 'mar', meetingPoint: 'Cais do Centro', upfrontCost: false };
const KEY = 'k'.repeat(40);

beforeEach(() => {
  state.operators = new Map([
    ['opA', { id: 'opA', name: 'Mar Azul', verificationStatus: 'APPROVED', countryId: 'BR', country: BR }],
    ['opP', { id: 'opP', name: 'Novo', verificationStatus: 'PENDING', countryId: 'BR', country: BR }],
  ]);
  state.cities = [{ id: 'buz', name: 'Búzios', countryId: 'BR' }, { id: 'ctg', name: 'Cartagena', countryId: 'CO' }];
  state.categories = [{ id: 'mar', name: 'Passeios de barco' }];
  state.experiences = [];
  state.availabilitySlots = [];
  state.bookings = [];
  state.audit = [];
  put.mockClear();
  process.env.CMS_ACTIVITIES_SERVICE_KEY = KEY;
});

describe('buceo: solo bautismo y fun dive (regla del dueño)', () => {
  it('reconoce un curso por el título; bautismo, fun dive y paseos en barco pasan', () => {
    for (const t of ['Curso introdutório de mergulho em Búzios', 'Curso Open Water de scuba', 'Formação de mergulhador', 'Tirar a certificação de mergulho']) expect(isDivingCourse({ title: t }), t).toBe(true);
    expect(isDivingCourse({ title: 'Curso básico', categorySlug: 'buceo' })).toBe(true);
    for (const t of ['Batismo de mergulho', 'Fun dive para mergulhadores certificados', 'Passeio de barco com parada para mergulho', 'Curso de culinária local']) expect(isDivingCourse({ title: t }), t).toBe(false);
  });
  it('no deja crear un curso ni cambiarle el nombre a una actividad para que lo sea', async () => {
    expect(await createActivity('opA', { ...GOOD, title: 'Curso de mergulho PADI' }, ACTOR)).toEqual({ ok: false, error: 'diving_course' });
    const r = await createActivity('opA', { ...GOOD, title: 'Batismo de mergulho' }, ACTOR);
    if (!r.ok) throw new Error(r.error);
    expect(await updateActivity('opA', r.activity.id, { title: 'Curso de mergulho' }, ACTOR)).toEqual({ ok: false, error: 'diving_course' });
  });
});

describe('piloto sin cobro: lo que tiene gasto previo espera a la Fase 2', () => {
  const statusOf = (id: string) => state.experiences.find((e: any) => e.id === id)!.status;
  it('buceo o «sí, pierdo dinero»: queda guardada como borrador; lo demás va a revisión', async () => {
    for (const [a, status] of [[{ title: 'Batismo de mergulho' }, 'DRAFT'], [{ title: 'Lancha privativa', upfrontCost: true }, 'DRAFT'], [{ title: 'Passeio de escuna' }, 'PENDING']] as const) {
      const r = await createActivity('opA', { ...GOOD, ...a }, ACTOR);
      expect(r.ok && r.activity.status, a.title).toBe(status);
    }
  });
  it('sin responder la pregunta no se crea', async () => {
    const { upfrontCost: _, ...rest } = GOOD;
    expect(await createActivity('opA', rest, ACTOR)).toEqual({ ok: false, error: 'invalid', fields: ['upfrontCost'] });
  });
  it('al editar: un sí o un nombre de buceo la retira del sitio; un no la manda a revisión, salvo el buceo', async () => {
    const r = await createActivity('opA', GOOD, ACTOR);
    if (!r.ok) throw new Error(r.error);
    const id = r.activity.id, exp = () => state.experiences.find((e: any) => e.id === id)!;
    exp().status = 'PUBLISHED';
    expect(await updateActivity('opA', id, { price: 200 }, ACTOR)).toMatchObject({ onHold: false, activity: { status: 'PUBLISHED' } });
    expect(await updateActivity('opA', id, { upfrontCost: true }, ACTOR)).toMatchObject({ ok: true, onHold: true, activity: { status: 'DRAFT' } });
    expect(await updateActivity('opA', id, { price: 210 }, ACTOR)).toMatchObject({ onHold: true, activity: { status: 'DRAFT' } });
    expect(await updateActivity('opA', id, { title: 'Fun dive na Ilha', upfrontCost: false }, ACTOR)).toMatchObject({ onHold: true, backToReview: false });
    expect(await updateActivity('opA', id, { title: 'Passeio de barco azul', upfrontCost: false }, ACTOR)).toMatchObject({ backToReview: true });
    expect(statusOf(id)).toBe('PENDING');
  });
  it('en la Fase 2 (PREPAID_BOOKINGS=on) no hay pregunta y el buceo va a revisión', async () => {
    process.env.PREPAID_BOOKINGS = 'on';
    try {
      const { upfrontCost: _, ...rest } = GOOD;
      const r = await createActivity('opA', { ...rest, title: 'Batismo de mergulho' }, ACTOR);
      expect(r.ok && r.activity.status).toBe('PENDING');
      expect((await listActivities('opA'))!.prepaid).toBe(true);
    } finally { delete process.env.PREPAID_BOOKINGS; }
  });
});

describe('validación', () => {
  it('campos obligatorios, límites y redondeo del precio', () => {
    expect(parseActivityInput({ ...GOOD, price: 179.999 }, false)).toMatchObject({ ok: true, value: { price: 180 } });
    const bad = parseActivityInput({ title: 'ab', description: 'corta', price: 0, durationMinutes: 10.5, capacity: 0, cityId: 'x y', categoryId: '' }, false);
    expect(bad).toEqual({ ok: false, fields: ['title', 'description', 'price', 'durationMinutes', 'capacity', 'cityId', 'categoryId'] });
    expect(parseActivityInput({ price: 200 }, true)).toEqual({ ok: true, value: { price: 200 } });
  });
  it('tipo de foto por los bytes; nombre aleatorio sin el original', async () => {
    expect(sniffPhotoType(JPEG)).toBe('image/jpeg');
    expect(sniffPhotoType(new TextEncoder().encode('<html><script>'))).toBeNull();
    expect(await uploadPhoto(new Blob(['<html>']), 'x', async () => 'u')).toEqual({ ok: false, error: 'photo_type' });
    const up = await uploadPhoto(new Blob([JPEG]), 'experiences', async (path) => path);
    expect(up.ok && /^experiences\/[A-Za-z0-9_-]{16}\.jpg$/.test(up.url)).toBe(true);
  });
  it('hora local de Brasil, no la del servidor', () => {
    expect(localInstantIn('2027-01-10', '09:00', 'America/Sao_Paulo')?.toISOString()).toBe('2027-01-10T12:00:00.000Z');
    expect(localDayStartIn('2027-02-30', 'America/Sao_Paulo')).toBeNull();
  });
});

describe('actividades del operador', () => {
  it('crea PENDING con historial; un operador sin aprobar no crea; ciudad de otro país no', async () => {
    const r = await createActivity('opA', GOOD, ACTOR);
    expect(r).toMatchObject({ ok: true, activity: { status: 'PENDING', cityName: 'Búzios', capacity: 12, meetingPoint: 'Cais do Centro' } });
    expect(state.audit[0]).toMatchObject({ action: 'CREATE', performedByUserId: '10', performedByRole: 'panel:manager' });
    expect(await createActivity('opP', GOOD, ACTOR)).toEqual({ ok: false, error: 'not_approved' });
    expect(await createActivity('opA', { ...GOOD, cityId: 'ctg' }, ACTOR)).toEqual({ ok: false, error: 'invalid_city' });
    const l = await listActivities('opA');
    expect(l).toMatchObject({ currency: 'BRL', timeZone: 'America/Sao_Paulo', operator: { approved: true }, cities: [{ id: 'buz', name: 'Búzios' }] });
    expect(l?.activities).toHaveLength(1);
  });
  it('edita solo lo suyo; una rechazada vuelve a revisión', async () => {
    const r = await createActivity('opA', GOOD, ACTOR);
    if (!r.ok) throw new Error();
    state.experiences[0].status = 'REJECTED';
    const u = await updateActivity('opA', r.activity.id, { price: 200, description: undefined }, ACTOR);
    expect(u).toMatchObject({ ok: true, backToReview: true, activity: { price: 200, status: 'PENDING' } });
    expect(state.audit.map((a: any) => a.action)).toEqual(['CREATE', 'UPDATE', 'STATUS_CHANGE']);
    expect(await updateActivity('opP', r.activity.id, { price: 1 }, ACTOR)).toEqual({ ok: false, error: 'not_found' });
    expect(await updateActivity('opA', r.activity.id, {}, ACTOR)).toMatchObject({ ok: false, error: 'invalid' });
  });
  it('fotos: agrega hasta 8, reordena y quita solo las suyas', async () => {
    const r = await createActivity('opA', GOOD, ACTOR);
    if (!r.ok) throw new Error();
    const a = await addPhoto('opA', r.activity.id, new Blob([JPEG]), 'gallery', ACTOR);
    const b = await addPhoto('opA', r.activity.id, new Blob([JPEG]), 'gallery', ACTOR);
    if (!a.ok || !b.ok) throw new Error();
    expect(b.images).toHaveLength(2);
    expect(await setPhotos('opA', r.activity.id, [b.url, a.url], ACTOR)).toEqual({ ok: true, images: [b.url, a.url] });
    expect(await setPhotos('opA', r.activity.id, ['https://evil.test/x.jpg'], ACTOR)).toEqual({ ok: false, error: 'invalid' });
    expect(await setPhotos('opA', r.activity.id, [a.url, a.url], ACTOR)).toEqual({ ok: false, error: 'invalid' });
    state.experiences[0].images = Array.from({ length: 8 }, (_, i) => `u${i}`);
    expect(await addPhoto('opA', r.activity.id, new Blob([JPEG]), 'gallery', ACTOR)).toEqual({ ok: false, error: 'too_many_photos' });
    expect((await addPhoto('opA', r.activity.id, new Blob([JPEG]), 'meeting', ACTOR)).ok).toBe(true);
    expect(state.experiences[0].meetingPointPhoto).toMatch(/^https:\/\/blob\.test\/experiences\//);
  });
  it('horarios: hora local, sin pasado ni duplicado; no se quita si deja reservas sin lugar', async () => {
    const r = await createActivity('opA', GOOD, ACTOR);
    if (!r.ok) throw new Error();
    const id = r.activity.id;
    const now = new Date('2027-01-05T15:00:00Z');
    const s1 = await addSlot('opA', id, { date: '2027-01-10', time: '09:00', capacity: 8 }, now);
    const s2 = await addSlot('opA', id, { date: '2027-01-10', time: '14:00', capacity: 6 }, now);
    if (!s1.ok || !s2.ok) throw new Error();
    expect(state.availabilitySlots[0].startTime.toISOString()).toBe('2027-01-10T12:00:00.000Z');
    expect(state.availabilitySlots[0].date.toISOString()).toBe('2027-01-10T03:00:00.000Z');
    expect(await addSlot('opA', id, { date: '2027-01-10', time: '09:00', capacity: 8 }, now)).toEqual({ ok: false, error: 'slot_exists' });
    expect(await addSlot('opA', id, { date: '2027-01-05', time: '11:00', capacity: 8 }, now)).toEqual({ ok: false, error: 'slot_past' });
    expect(await addSlot('opA', id, { date: '2027-01-11', time: '09:00', capacity: 51 }, now)).toEqual({ ok: false, error: 'invalid' });
    state.bookings.push({ id: 1, experienceId: id, date: new Date('2027-01-10T12:00:00Z'), guests: 7, status: 'CONFIRMED' });
    const view = await listSlots('opA', id, now);
    expect(view).toMatchObject({ ok: true, days: [{ date: '2027-01-10', capacity: 14, booked: 7, slots: [{ time: '09:00' }, { time: '14:00' }] }] });
    expect(await removeSlot('opA', id, s1.slot.id)).toEqual({ ok: false, error: 'has_bookings', booked: 7 });
    expect(await removeSlot('opA', id, s2.slot.id)).toEqual({ ok: true });
    expect(await removeSlot('opP', id, s1.slot.id)).toEqual({ ok: false, error: 'not_found' });
  });
  it('repite un horario por semanas, sin duplicar los que ya existen, y avisa cuándo se acaban', async () => {
    const r = await createActivity('opA', GOOD, ACTOR);
    if (!r.ok) throw new Error();
    const id = r.activity.id;
    const now = new Date('2027-01-05T15:00:00Z'); // martes
    expect(repeatDates('2027-01-05', '2027-01-18', [6, 0])).toEqual(['2027-01-09', '2027-01-10', '2027-01-16', '2027-01-17']);
    expect([repeatDates('2027-01-05', '2028-01-05', [1]), repeatDates('2027-01-05', '2027-01-04', [1]), repeatDates('2027-01-05', '2027-01-06', [])]).toEqual([null, null, null]);
    await addSlot('opA', id, { date: '2027-01-09', time: '09:00', capacity: 5 }, now);
    const rep = { date: '2027-01-05', until: '2027-01-18', weekdays: [0, 6], time: '09:00', capacity: 8 };
    expect(await addSlot('opA', id, rep, now)).toMatchObject({ ok: true, added: 3, skipped: 1 });
    expect(state.availabilitySlots.find((s: any) => s.startTime.toISOString() === '2027-01-09T12:00:00.000Z').capacity).toBe(5);
    expect(await addSlot('opA', id, rep, now)).toEqual({ ok: false, error: 'slot_exists' });
    const list = await listActivities('opA');
    expect(list!.activities.find((a) => a.id === id)).toMatchObject({ lastDeparture: '2027-01-17' });
    // Quitar «esta y las siguientes»: la que tiene reserva se queda.
    state.bookings.push({ id: 9, experienceId: id, date: new Date('2027-01-16T12:00:00Z'), guests: 2, status: 'CONFIRMED' });
    const from = state.availabilitySlots.find((x: any) => x.startTime.toISOString() === '2027-01-10T12:00:00.000Z').id;
    expect(await removeSlotsFrom('opP', id, from)).toEqual({ ok: false, error: 'not_found' });
    expect(await removeSlotsFrom('opA', id, from)).toEqual({ ok: true, removed: 2, kept: 1 });
    expect(state.availabilitySlots.filter((x: any) => x.experienceId === id)).toHaveLength(2);
  });
});

describe('rutas internas', () => {
  const req = (method: string, path: string, body?: unknown, key = KEY) => new NextRequest(`https://cms.test/cms${path}`, {
    method, headers: { 'x-service-key': key, ...(body !== undefined && !(body instanceof FormData) ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
  });
  it('clave: sin variable 404, clave mala 401', async () => {
    expect((await list.GET(req('GET', '/api/internal/activities?operatorId=opA', undefined, 'mala'))).status).toBe(401);
    delete process.env.CMS_ACTIVITIES_SERVICE_KEY;
    expect((await list.GET(req('GET', '/api/internal/activities?operatorId=opA'))).status).toBe(404);
  });
  it('crear, editar, foto y horario de punta a punta', async () => {
    const c = await list.POST(req('POST', '/api/internal/activities', { operatorId: 'opA', actor: { userId: 10, email: 'ger@x.com', role: 'manager' }, activity: GOOD }));
    expect(c.status).toBe(201);
    const id = (await c.json()).activity.id;
    expect((await list.POST(req('POST', '/api/internal/activities', { operatorId: 'opP', activity: GOOD }))).status).toBe(409);
    expect((await list.PATCH(req('PATCH', '/api/internal/activities', { operatorId: 'opA', activityId: id, changes: { price: -1 } }))).status).toBe(400);
    const f = new FormData();
    f.set('operatorId', 'opA'); f.set('activityId', id); f.set('kind', 'gallery'); f.set('actorUserId', '10'); f.set('file', new Blob([JPEG]), 'minha foto.jpg');
    const p = await photosRoute.POST(req('POST', '/api/internal/activities/photos', f));
    expect(p.status).toBe(201);
    expect(put.mock.calls[0]?.[0]).not.toContain('minha');
    const bad = new FormData();
    bad.set('operatorId', 'opA'); bad.set('activityId', id); bad.set('file', new Blob(['<svg onload=1>']), 'x.jpg');
    expect((await photosRoute.POST(req('POST', '/api/internal/activities/photos', bad))).status).toBe(400);
    const s = await slotsRoute.POST(req('POST', '/api/internal/activities/slots', { operatorId: 'opA', activityId: id, date: '2099-01-10', time: '09:00', capacity: 5 }));
    expect(s.status).toBe(201);
    expect((await slotsRoute.GET(req('GET', `/api/internal/activities/slots?operatorId=opA&activityId=${id}&days=120`))).status).toBe(200);
  });
});

describe('actividades repetidas', () => {
  it('el mismo operador no crea dos veces la misma (título y ciudad); otro operador sí puede', async () => {
    const first = await createActivity('opA', GOOD, ACTOR);
    expect(first.ok).toBe(true);
    expect(await createActivity('opA', { ...GOOD, title: ' passeio de BÁRCO!' }, ACTOR)).toMatchObject({ ok: false, error: 'duplicate' });
    state.operators.set('opB', { id: 'opB', name: 'Outro', verificationStatus: 'APPROVED', countryId: 'BR', country: BR });
    expect((await createActivity('opB', GOOD, ACTOR)).ok).toBe(true);
    const other = await createActivity('opA', { ...GOOD, title: 'Trilha do mirante' }, ACTOR);
    if (!other.ok || !first.ok) throw new Error('no creó');
    expect(await updateActivity('opA', other.activity.id, { title: 'Passeio de barco' }, ACTOR)).toMatchObject({ ok: false, error: 'duplicate' });
    expect((await updateActivity('opA', first.activity.id, { title: 'Passeio de Barco', price: 200 }, ACTOR)).ok).toBe(true);
  });
});
