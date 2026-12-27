import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { state } from './fakes/db';
import { POST } from '@/app/api/internal/owner/route';
import { ownerEmail } from '@/services/admin/owner';

const KEY = 'a'.repeat(40);
const call = async (email: unknown, key = KEY) => {
  const r = await POST(new Request('https://cms.test/api/internal/owner', { method: 'POST', headers: { 'content-type': 'application/json', 'x-service-key': key }, body: JSON.stringify({ email }) }) as any);
  return [r.status, (await r.json()).ready];
};
beforeEach(() => {
  process.env.CMS_AUTH_SERVICE_KEY = KEY;
  process.env.OWNER_EMAIL = 'Dono@exemplo.com ';
  state.users = [{ id: 1, email: 'admin@nativago.com', role: 'SUPERADMIN', password: 'vieja' }, { id: 2, email: 'socio@exemplo.com', role: 'SUPERADMIN', password: 'p' }, { id: 3, email: 'op@exemplo.com', role: 'OPERATOR_AGENCY', password: 'p' }];
});
afterEach(() => { delete process.env.CMS_AUTH_SERVICE_KEY; delete process.env.OWNER_EMAIL; });

describe('primer acceso del dueño (/api/internal/owner)', () => {
  it('solo el correo de OWNER_EMAIL crea la cuenta; cualquier otro no', async () => {
    expect(await call('otro@exemplo.com')).toEqual([200, false]);
    expect(await call(undefined)).toEqual([200, false]);
    expect(state.users).toHaveLength(3);
    expect(await call('dono@exemplo.com')).toEqual([200, true]);
    expect(state.users[3]).toMatchObject({ email: 'dono@exemplo.com', role: 'SUPERADMIN' });
    expect(state.users[3].password).toMatch(/^\$2/);
  }, 20_000);
  it('retira al superadmin del dominio ajeno y respeta a los demás; repetir no cambia nada', async () => {
    await call('dono@exemplo.com');
    expect(state.users[0].email).toBe('desativado-1@nativago.invalid');
    expect(state.users[0].password).not.toBe('vieja');
    expect(state.users[1]).toMatchObject({ email: 'socio@exemplo.com', password: 'p' });
    const saved = state.users[3].password;
    expect(await call('dono@exemplo.com')).toEqual([200, true]);
    expect([state.users.length, state.users[3].password]).toEqual([4, saved]);
  }, 20_000);
  it('si el dueño ya tenía cuenta de operador, sube a superadmin y su contraseña anterior deja de servir', async () => {
    process.env.OWNER_EMAIL = 'op@exemplo.com';
    expect(await call('op@exemplo.com')).toEqual([200, true]);
    expect(state.users).toHaveLength(3);
    expect(state.users[2].role).toBe('SUPERADMIN');
    expect(state.users[2].password).toMatch(/^\$2/);
    expect(state.users[0].email).toBe('desativado-1@nativago.invalid');
    const saved = state.users[2].password;
    await call('op@exemplo.com');
    expect(state.users[2].password).toBe(saved);
  }, 20_000);
  it('sin variable, con un dominio ajeno o sin clave no hace nada', async () => {
    expect([ownerEmail({}), ownerEmail({ OWNER_EMAIL: 'x' }), ownerEmail({ OWNER_EMAIL: 'admin@nativago.com' })]).toEqual([null, null, null]);
    expect((await call('dono@exemplo.com', 'b'.repeat(40)))[0]).toBe(401);
    delete process.env.CMS_AUTH_SERVICE_KEY;
    expect((await call('dono@exemplo.com'))[0]).toBe(404);
  });
});
