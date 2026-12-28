import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { state } from './fakes/db';

const mail = vi.hoisted(() => ({ sent: [] as { subject: string; html: string }[] }));
vi.mock('@/lib/mailer', () => ({ isEmailConfigured: () => true, sendEmail: async (m: { subject: string; html: string }) => { mail.sent.push(m); } }));

const { GET, POST } = await import('@/app/api/internal/admin/activities/route');
const { listActivities } = await import('@/services/catalog/operatorActivities');
const { requestSiteRebuild } = await import('@/services/site/rebuild');
const { mapExperienceToCard } = await import('@/infrastructure/persistence/prisma/mappers/experienceMapper');

const KEY = 'a'.repeat(40);
const HOOK = 'https://api.vercel.com/v1/integrations/deploy/prj_x/abc';
const req = (method: string, body?: unknown, qs = '', key = KEY) => new NextRequest(`http://cms.test/api/internal/admin/activities${qs}`, {
  method, headers: { 'content-type': 'application/json', 'x-service-key': key }, body: body === undefined ? undefined : JSON.stringify(body),
});
const act = async (activityId: string, action: string, notes?: string) => {
  const res = await POST(req('POST', { activityId, action, notes, actorUserId: 2, actorRole: 'support' }));
  return { status: res.status, body: await res.json() };
};
const exp = (id: string, status: string, operatorId = 'opA', createdAt = '2026-12-20') => ({ id, title: `Barco ${id}`, description: 'd', price: 150, durationMinutes: 60, capacity: 8, cityId: 'buz', categoryId: 'mar', images: [], status, operatorId, createdAt: new Date(createdAt) });
const fetchMock = vi.fn(async () => new Response('{}', { status: 201 }));

beforeEach(() => {
  const country = { code: 'BR', defaultCurrency: { code: 'BRL' }, timezone: { ianaName: 'America/Sao_Paulo' } };
  process.env.CMS_ADMIN_SERVICE_KEY = KEY;
  process.env.SITE_DEPLOY_HOOK_URL = HOOK;
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockClear();
  mail.sent.length = 0;
  state.audit = [];
  state.operators = new Map([
    ['opA', { id: 'opA', name: 'Mar Azul', email: 'a@x.com', verificationStatus: 'APPROVED', countryId: 'BR', country }],
    ['opP', { id: 'opP', name: 'Novo', email: 'p@x.com', verificationStatus: 'PENDING', countryId: 'BR', country }],
  ]);
  state.cities = [{ id: 'buz', name: 'Búzios', countryId: 'BR' }];
  state.categories = [{ id: 'mar', name: 'Paseos en barco', slug: 'paseos-barco' }];
  state.experiences = [exp('e1', 'PENDING'), exp('e2', 'PUBLISHED'), exp('e3', 'PENDING', 'opP')].map((e) => ({ ...e, operator: state.operators.get(e.operatorId) }));
});
afterEach(() => { vi.unstubAllGlobals(); delete process.env.SITE_DEPLOY_HOOK_URL; });

describe('revisión de actividades (/api/internal/admin/activities)', () => {
  it('un curso de buceo no se publica', async () => {
    state.experiences[0].title = 'Curso de mergulho';
    expect(await act('e1', 'publish')).toMatchObject({ status: 409, body: { error: 'diving_course' } });
    expect(state.experiences[0].status).toBe('PENDING');
  });
  it('el buceo espera a la Fase 2; con cobro encendido sí se publica', async () => {
    state.experiences[0].title = 'Batismo de mergulho';
    expect(await act('e1', 'publish')).toMatchObject({ status: 409, body: { error: 'needs_prepay' } });
    process.env.PREPAID_BOOKINGS = 'on';
    try { expect((await act('e1', 'publish')).status).toBe(200); } finally { delete process.env.PREPAID_BOOKINGS; }
  });
  it('sin clave o con otra no entra; lista solo lo pendiente o todo', async () => {
    expect((await GET(req('GET', undefined, '', 'z'.repeat(40)))).status).toBe(401);
    const pending = await (await GET(req('GET'))).json();
    expect(pending.activities.map((a: { id: string }) => a.id)).toEqual(['e1', 'e3']);
    expect(pending.activities[1].operator).toEqual({ id: 'opP', name: 'Novo', approved: false });
    expect((await (await GET(req('GET', undefined, '?filtro=all'))).json()).activities).toHaveLength(3);
  });
  it('publicar: cambia el estado, avisa al operador, deja historial y pide reconstruir el sitio', async () => {
    expect((await act('e1', 'publish')).body).toEqual({ ok: true, status: 'PUBLISHED', emailSent: true, siteRebuild: true });
    expect(mail.sent[0].subject).toBe('Atividade publicada — Barco e1');
    expect(state.audit[0]).toMatchObject({ action: 'STATUS_CHANGE', performedByUserId: '2', performedByRole: 'panel:support' });
    expect(fetchMock).toHaveBeenCalledWith(HOOK, expect.objectContaining({ method: 'POST' }));
    expect((await act('e1', 'publish')).status).toBe(409);
  });
  it('no publica la de un operador sin aprobar', async () => {
    expect(await act('e3', 'publish')).toEqual({ status: 409, body: { ok: false, error: 'operator_not_approved' } });
  });
  it('no aprobar exige motivo; el motivo llega por correo (escapado) y al panel del operador', async () => {
    expect((await act('e1', 'reject', ' x ')).status).toBe(400);
    expect((await act('e1', 'reject', 'Falta foto <b>real</b> do barco')).body.status).toBe('REJECTED');
    expect(mail.sent[0].html).toContain('Falta foto &lt;b&gt;real');
    expect(fetchMock).not.toHaveBeenCalled(); // nunca estuvo publicada
    const mine = await listActivities('opA');
    expect(mine?.activities.find((a) => a.id === 'e1')?.reviewNote).toBe('Falta foto <b>real</b> do barco');
  });
  it('retirar una publicada la quita del sitio; una pendiente no se retira', async () => {
    expect((await act('e2', 'unpublish', 'Operador pediu pausa')).body.status).toBe('REJECTED');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await act('e1', 'unpublish', 'Operador pediu pausa')).status).toBe(409);
  });
  it('datos raros → 400; desconocida → 404', async () => {
    expect((await act('e1', 'borrar')).status).toBe(400);
    expect((await act('nada', 'publish')).status).toBe(404);
  });
});

describe('reconstrucción del sitio', () => {
  it('sin variable no hace nada; una dirección ajena se ignora; un fallo no rompe', async () => {
    expect(await requestSiteRebuild('x', {})).toBe(false);
    expect(await requestSiteRebuild('x', { SITE_DEPLOY_HOOK_URL: 'https://otro.test/hook' })).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockRejectedValueOnce(new Error('red'));
    expect(await requestSiteRebuild('x', { SITE_DEPLOY_HOOK_URL: HOOK })).toBe(false);
  });
});

it('el catálogo público no entrega el teléfono del operador (P31)', () => {
  const card = mapExperienceToCard({ ...exp('e1', 'PUBLISHED'), operator: { id: 'opA', name: 'Mar Azul', phone: '22999' } } as never);
  expect(card.operator).toEqual({ id: 'opA', name: 'Mar Azul', phone: null });
});
