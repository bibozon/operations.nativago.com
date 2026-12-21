import { beforeEach, describe, expect, it } from 'vitest';
import { state } from './fakes/db';
import { GET, POST } from '@/app/api/public/reviews/route';

const exp = { id: 'e1', title: 'Passeio de barco', operatorId: 'op-A', operator: { name: 'Búzios Mar' } };
const mk = (code: string, extra: object = {}) => ({ id: state.bookings.length + 1, bookingCode: code, status: 'CONFIRMED', checkedInAt: null, customerName: 'Maria da Silva Souza', experience: exp, review: null, ...extra });
const get = (code: string) => GET({ nextUrl: new URL(`https://cms.test/api/public/reviews?code=${code}`) } as any);
const post = (body: object) => POST(new Request('https://cms.test/api/public/reviews', { method: 'POST', body: JSON.stringify(body) }) as any);

beforeEach(() => {
  state.bookings = [];
  state.bookings.push(mk('NV-VEIO', { checkedInAt: new Date('2026-12-20T13:00:00Z') }));
  state.bookings.push(mk('NV-NAOVEIO'));
  state.bookings.push(mk('NV-CANC', { status: 'CANCELLED', checkedInAt: new Date() }));
});

describe('valoraciones públicas', () => {
  it('solo quien hizo check-in puede valorar (las valoraciones deciden la comisión del pionero)', async () => {
    const r = await post({ code: 'NV-NAOVEIO', rating: 1 });
    expect(r.status).toBe(409);
    expect((await r.json()).error).toBe('not_checked_in');
    expect((await get('NV-NAOVEIO')).status).toBe(409);
    expect((await post({ code: 'NV-VEIO', rating: 5, comment: 'Ótimo' })).status).toBe(200);
  });
  it('una sola vez por reserva; cancelada no valora', async () => {
    await post({ code: 'NV-VEIO', rating: 5 });
    const again = await post({ code: 'NV-VEIO', rating: 1 });
    expect([again.status, (await again.json()).error]).toEqual([409, 'already_reviewed']);
    expect((await post({ code: 'NV-CANC', rating: 3 })).status).toBe(409);
  });
  it('el GET sin login no expone el nombre completo del viajero: solo el primer nombre', async () => {
    const body = await (await get('NV-VEIO')).json();
    expect(body.guestName).toBe('Maria');
    expect(JSON.stringify(body)).not.toContain('Souza');
  });
  it('entradas inválidas', async () => {
    expect((await post({ code: 'NV-VEIO', rating: 6 })).status).toBe(400);
    expect((await post({ rating: 5 })).status).toBe(400);
    expect((await post({ code: 'NV-NADA', rating: 5 })).status).toBe(404);
  });
});
