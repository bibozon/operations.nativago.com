import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import bcrypt from 'bcryptjs';
import { state } from './fakes/db';
import { POST } from '@/app/api/internal/password/route';

const KEY = 'a'.repeat(40);
const OLD = '$2a$04$abcdefghijklmnopqrstuuK1Gq2s0c7c8dQ2nQ2Yk9bT3bG7Xk1mW';
const req = (body: unknown, key: string | null = KEY) => new Request('https://cms.test/api/internal/password', {
  method: 'POST', headers: { 'content-type': 'application/json', ...(key ? { 'x-service-key': key } : {}) }, body: JSON.stringify(body),
}) as any;
const ok = { userId: 7, expectedHash: OLD, newPassword: 'nova-senha-segura-1' };

beforeEach(() => {
  state.users = [{ id: 7, email: 'gerente@x.co', password: OLD }];
  process.env.CMS_AUTH_SERVICE_KEY = KEY;
});
afterEach(() => { delete process.env.CMS_AUTH_SERVICE_KEY; });

describe('ruta de servicio /api/internal/password', () => {
  it('sin clave configurada (o corta) la ruta no existe: 404; clave equivocada: 401', async () => {
    delete process.env.CMS_AUTH_SERVICE_KEY;
    expect((await POST(req(ok))).status).toBe(404);
    process.env.CMS_AUTH_SERVICE_KEY = 'corta';
    expect((await POST(req(ok))).status).toBe(404);
    process.env.CMS_AUTH_SERVICE_KEY = KEY;
    expect((await POST(req(ok, 'otra'))).status).toBe(401);
    expect((await POST(req(ok, null))).status).toBe(401);
  });
  it('cambia la contraseña con bcrypt (costo 12) si la actual es la esperada', async () => {
    const r = await POST(req(ok));
    expect(r.status).toBe(200);
    const saved = state.users[0].password as string;
    expect(saved).toMatch(/^\$2[aby]\$12\$/);
    expect(await bcrypt.compare('nova-senha-segura-1', saved)).toBe(true);
  }, 20_000);
  it('un solo uso: el segundo envío del mismo enlace → 409; dos a la vez → solo uno gana', async () => {
    expect((await POST(req(ok))).status).toBe(200);
    expect((await POST(req(ok))).status).toBe(409);
    state.users = [{ id: 7, email: 'gerente@x.co', password: OLD }];
    const both = await Promise.all([POST(req(ok)), POST(req({ ...ok, newPassword: 'outra-senha-segura' }))]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  }, 30_000);
  it('cuenta inexistente → 409 (misma respuesta); datos inválidos → 400', async () => {
    expect((await POST(req({ ...ok, userId: 99 }))).status).toBe(409);
    for (const bad of [{ ...ok, userId: '7' }, { ...ok, expectedHash: 'x' }, { ...ok, newPassword: 'curta' }, { ...ok, newPassword: 'x'.repeat(201) }, {}]) {
      expect((await POST(req(bad))).status).toBe(400);
    }
  });
});
