import { beforeEach, describe, expect, it } from 'vitest';
import bcrypt from 'bcryptjs';
import { NextRequest } from 'next/server';
import { state } from './fakes/db';
import { parseInvite } from '@/services/operator/team';
import { DELETE, GET, PATCH, POST } from '@/app/api/internal/team/route';

const KEY = 't'.repeat(40);
const req = (method: string, query = '', body?: unknown, key = KEY) => new NextRequest(`http://cms.test/api/internal/team${query}`, {
  method, headers: { 'content-type': 'application/json', 'x-service-key': key }, body: body === undefined ? undefined : JSON.stringify(body),
});

beforeEach(() => {
  process.env.CMS_TEAM_SERVICE_KEY = KEY;
  state.users = [
    { id: 1, name: 'Dona Marta', email: 'dona@mar.com', password: 'hash-dona', role: 'OPERATOR_AGENCY' },
    { id: 2, name: 'Bruno Gerente', email: 'bruno@mar.com', password: 'hash-bruno', role: 'OPERATOR_AGENCY' },
    { id: 9, name: 'Outra Pessoa', email: 'outra@x.com', password: 'hash-outra', role: 'OPERATOR_AGENCY' },
  ];
  state.operators = new Map([['op-A', { id: 'op-A', name: 'Mar Azul Turismo', type: 'AGENCY', userId: 1 }], ['op-F', { id: 'op-F', name: 'Guia Pedro', type: 'FREELANCE', userId: 9 }]]);
  state.members = [{ id: 'm1', operatorId: 'op-A', userId: 1, role: 'ADMIN' }, { id: 'm2', operatorId: 'op-A', userId: 2, role: 'ADMIN' }, { id: 'm9', operatorId: 'op-F', userId: 9, role: 'ADMIN' }];
});

describe('equipo del operador (/api/internal/team)', () => {
  it('sin clave configurada 404; clave equivocada 401', async () => {
    delete process.env.CMS_TEAM_SERVICE_KEY;
    expect((await GET(req('GET', '?operatorId=op-A'))).status).toBe(404);
    process.env.CMS_TEAM_SERVICE_KEY = KEY;
    expect((await GET(req('GET', '?operatorId=op-A', undefined, 'x'.repeat(40)))).status).toBe(401);
  });

  it('lista: el dueño primero y marcado; nunca contraseñas', async () => {
    const body = await (await GET(req('GET', '?operatorId=op-A'))).json();
    expect(body.operator).toEqual({ id: 'op-A', name: 'Mar Azul Turismo', type: 'AGENCY' });
    expect(body.members.map((m: { userId: number; isOwner: boolean }) => [m.userId, m.isOwner])).toEqual([[1, true], [2, false]]);
    expect(JSON.stringify(body)).not.toContain('hash-');
    expect((await GET(req('GET', '?operatorId=nao-existe'))).status).toBe(404);
  });

  it('invitar crea la cuenta con una contraseña aleatoria que nadie conoce y el papel elegido', async () => {
    const res = await POST(req('POST', '', { operatorId: 'op-A', email: ' Ana@Mar.com ', name: 'Ana Operária', role: 'STAFF' }));
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(body).toMatchObject({ operatorName: 'Mar Azul Turismo', member: { email: 'ana@mar.com', role: 'STAFF', isOwner: false } });
    const user = state.users.find((u: { email: string }) => u.email === 'ana@mar.com');
    expect(user.role).toBe('OPERATOR_AGENCY');
    expect(user.password).toMatch(/^\$2[aby]\$12\$/);
    expect(await bcrypt.compare('', user.password)).toBe(false);
    expect(state.members.find((m: { userId: number }) => m.userId === user.id)).toMatchObject({ operatorId: 'op-A', role: 'STAFF' });
  });

  it('freelance también puede tener equipo (D5): el invitado queda como OPERATOR_FREELANCE', async () => {
    await POST(req('POST', '', { operatorId: 'op-F', email: 'ajudante@x.com', name: 'Ajudante', role: 'STAFF' }));
    expect(state.users.find((u: { email: string }) => u.email === 'ajudante@x.com').role).toBe('OPERATOR_FREELANCE');
  });

  it('correo que ya tiene cuenta → 409 (sin crear nada); datos inválidos → 400', async () => {
    const before = state.users.length;
    const dup = await POST(req('POST', '', { operatorId: 'op-A', email: 'OUTRA@x.com', name: 'X Y', role: 'STAFF' }));
    expect([dup.status, (await dup.json()).error]).toEqual([409, 'email_taken']);
    expect(state.users.length).toBe(before);
    expect((await POST(req('POST', '', { operatorId: 'op-A', email: 'novo@x.com', name: 'N', role: 'STAFF' }))).status).toBe(400);
    expect((await POST(req('POST', '', { operatorId: 'op-A', email: 'novo@x.com', name: 'Novo', role: 'SUPERADMIN' }))).status).toBe(400);
  });

  it('cambiar papel: sí a otro miembro; nunca al dueño ni a uno mismo', async () => {
    expect((await PATCH(req('PATCH', '', { operatorId: 'op-A', userId: 2, role: 'STAFF', actorUserId: 1 }))).status).toBe(200);
    expect(state.members.find((m: { userId: number }) => m.userId === 2).role).toBe('STAFF');
    const owner = await PATCH(req('PATCH', '', { operatorId: 'op-A', userId: 1, role: 'STAFF', actorUserId: 2 }));
    expect([owner.status, (await owner.json()).error]).toEqual([409, 'owner']);
    const self = await PATCH(req('PATCH', '', { operatorId: 'op-A', userId: 2, role: 'ADMIN', actorUserId: 2 }));
    expect((await self.json()).error).toBe('self');
    expect((await PATCH(req('PATCH', '', { operatorId: 'op-A', userId: 9, role: 'STAFF', actorUserId: 1 }))).status).toBe(404); // de otro operador
  });

  it('quitar: borra el vínculo y cambia la contraseña (sus sesiones caen); el dueño y uno mismo, no', async () => {
    expect((await DELETE(req('DELETE', '?operatorId=op-A&userId=1&actorUserId=2'))).status).toBe(409);
    expect((await DELETE(req('DELETE', '?operatorId=op-A&userId=2&actorUserId=2'))).status).toBe(409);
    expect((await DELETE(req('DELETE', '?operatorId=op-A&userId=2&actorUserId=1'))).status).toBe(200);
    expect(state.members.some((m: { userId: number; operatorId: string }) => m.userId === 2 && m.operatorId === 'op-A')).toBe(false);
    expect(state.users.find((u: { id: number }) => u.id === 2).password).not.toBe('hash-bruno');
    expect((await DELETE(req('DELETE', '?operatorId=op-A&userId=2&actorUserId=1'))).status).toBe(404);
  });

  it('validación pura de la invitación', () => {
    expect(parseInvite({ email: 'a@b.co', name: 'Al', role: 'ADMIN' })).toEqual({ ok: true, value: { email: 'a@b.co', name: 'Al', role: 'ADMIN' } });
    expect(parseInvite({ email: 'a@b', name: 'Al', role: 'ADMIN' }).ok).toBe(false);
  });
});
