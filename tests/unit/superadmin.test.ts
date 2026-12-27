import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { state } from './fakes/db';

const contract = vi.hoisted(() => ({ fail: false, calls: [] as string[] }));
vi.mock('@/services/operator/contract', () => ({
  buildOperatorContract: async (id: string) => { contract.calls.push(id); if (contract.fail) throw new Error('pdf'); return { ok: true }; },
}));

const { GET: listOps, POST: actOp } = await import('@/app/api/internal/admin/operators/route');
const { DELETE: delStaff, GET: listStaff, POST: newStaff } = await import('@/app/api/internal/admin/staff/route');

const KEY = 'a'.repeat(40);
const req = (method: string, path: string, body?: unknown, key = KEY) => new NextRequest(`http://cms.test/api/internal/admin/${path}`, {
  method, headers: { 'content-type': 'application/json', 'x-service-key': key }, body: body === undefined ? undefined : JSON.stringify(body),
});
const op = (id: string, verificationStatus: string, extra: Record<string, unknown> = {}) => [id, {
  id, name: `Op ${id}`, type: 'AGENCY', email: `${id}@x.com`, phone: null, countryId: 'br', verificationStatus, licenseNumber: '123', licenseDocument: null,
  reviewNotes: 'nota antiga', createdAt: new Date('2026-12-20T00:00:00Z'), userId: 50, city: { name: 'Búzios' }, ...extra,
}] as const;

beforeEach(() => {
  process.env.CMS_ADMIN_SERVICE_KEY = KEY;
  contract.fail = false;
  contract.calls = [];
  state.operators = new Map([op('op-new', 'DRAFT'), op('op-pend', 'PENDING'), op('op-ok', 'APPROVED'), op('op-sus', 'SUSPENDED')]);
  state.documentTypes = [{ id: 'dt1', countryId: 'br', code: 'CADASTUR', label: 'Cadastur', isRequired: true }];
  state.members = [{ id: 'm1', operatorId: 'op-ok', userId: 50, role: 'ADMIN' }];
  state.users = [
    { id: 1, name: 'Super', email: 'sa@n.com', role: 'SUPERADMIN', password: 'h' },
    { id: 2, name: 'Sofia Suporte', email: 'sofia@n.com', role: 'SUPPORT', password: 'h' },
    { id: 50, name: 'Dona', email: 'dona@x.com', role: 'OPERATOR_AGENCY', password: 'h' },
  ];
});

describe('verificación de operadores (/api/internal/admin/operators)', () => {
  it('sin clave 404; clave equivocada 401', async () => {
    delete process.env.CMS_ADMIN_SERVICE_KEY;
    expect((await listOps(req('GET', 'operators'))).status).toBe(404);
    process.env.CMS_ADMIN_SERVICE_KEY = KEY;
    expect((await listOps(req('GET', 'operators', undefined, 'z'.repeat(40)))).status).toBe(401);
  });
  it('por revisar: DRAFT/PENDING/INFO_NEEDED con su estado y documentos faltantes', async () => {
    const body = await (await listOps(req('GET', 'operators'))).json();
    expect(body.operators.map((o: { id: string }) => o.id).sort()).toEqual(['op-new', 'op-pend']);
    expect(body.operators.find((o: { id: string }) => o.id === 'op-new')).toMatchObject({ reviewState: 'DRAFT', missingDocuments: ['Cadastur'], city: 'Búzios' });
    expect((await (await listOps(req('GET', 'operators?filtro=all'))).json()).operators).toHaveLength(4);
  });
  it('aprobar: APPROVED, limpia la nota y genera el contrato; si el contrato falla, la aprobación queda y se avisa', async () => {
    const r = await (await actOp(req('POST', 'operators', { operatorId: 'op-pend', action: 'approve', actorUserId: 1 }))).json();
    expect(r).toEqual({ ok: true, status: 'APPROVED', contractGenerated: true, emailSent: false }); // sin RESEND_API_KEY en la prueba
    expect(state.operators.get('op-pend')).toMatchObject({ verificationStatus: 'APPROVED', reviewNotes: null });
    expect(contract.calls).toEqual(['op-pend']);
    contract.fail = true;
    expect(await (await actOp(req('POST', 'operators', { operatorId: 'op-new', action: 'approve' }))).json()).toEqual({ ok: true, status: 'APPROVED', contractGenerated: false, emailSent: false });
  });
  it('pedir información guarda la nota; transiciones inválidas → 409; desconocido → 404; acción rara → 400', async () => {
    await actOp(req('POST', 'operators', { operatorId: 'op-new', action: 'request_info', notes: ' Falta o Cadastur ' }));
    expect(state.operators.get('op-new')).toMatchObject({ verificationStatus: 'INFO_NEEDED', reviewNotes: 'Falta o Cadastur' });
    expect((await actOp(req('POST', 'operators', { operatorId: 'op-ok', action: 'approve' }))).status).toBe(409);
    expect((await actOp(req('POST', 'operators', { operatorId: 'op-ok', action: 'reactivate' }))).status).toBe(409);
    expect((await (await actOp(req('POST', 'operators', { operatorId: 'op-sus', action: 'reactivate' }))).json()).status).toBe('APPROVED');
    expect((await actOp(req('POST', 'operators', { operatorId: 'nao', action: 'approve' }))).status).toBe(404);
    expect((await actOp(req('POST', 'operators', { operatorId: 'op-new', action: 'borrar' }))).status).toBe(400);
  });
});

describe('usuarios de soporte (/api/internal/admin/staff)', () => {
  it('lista soporte y superadmins (no operadores), sin contraseñas', async () => {
    const body = await (await listStaff(req('GET', 'staff'))).json();
    expect(body.staff.map((u: { userId: number }) => u.userId).sort()).toEqual([1, 2]);
    expect(JSON.stringify(body)).not.toContain('"password"');
  });
  it('crea soporte con contraseña aleatoria; correo usado → 409; inválido → 400', async () => {
    const res = await newStaff(req('POST', 'staff', { name: 'Tiago', email: ' Tiago@N.com ' }));
    expect(res.status).toBe(201);
    const t = state.users.find((u: { email: string }) => u.email === 'tiago@n.com');
    expect(t.role).toBe('SUPPORT');
    expect(t.password).toMatch(/^\$2[aby]\$12\$/);
    expect((await newStaff(req('POST', 'staff', { name: 'Outro', email: 'dona@x.com' }))).status).toBe(409);
    expect((await newStaff(req('POST', 'staff', { name: 'T', email: 'x@y.co' }))).status).toBe(400);
  });
  it('quitar: borra al de soporte; nunca a un superadmin, a un operador ni a uno mismo', async () => {
    expect((await (await delStaff(req('DELETE', 'staff?userId=1&actorUserId=2'))).json()).error).toBe('not_support');
    expect((await (await delStaff(req('DELETE', 'staff?userId=50&actorUserId=1'))).json()).error).toBe('not_support');
    expect((await (await delStaff(req('DELETE', 'staff?userId=2&actorUserId=2'))).json()).error).toBe('self');
    expect((await delStaff(req('DELETE', 'staff?userId=2&actorUserId=1'))).status).toBe(200);
    expect(state.users.some((u: { id: number }) => u.id === 2)).toBe(false);
    expect((await delStaff(req('DELETE', 'staff?userId=2&actorUserId=1'))).status).toBe(404);
  });
});
