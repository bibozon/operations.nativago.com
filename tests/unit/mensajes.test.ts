import { beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { state } from './fakes/db';
import { GET as list, POST as panel } from '@/app/api/internal/messages/route';
import { POST as guest } from '@/app/api/catalog/bookings/[code]/messages/route';
import { GET as detail } from '@/app/api/catalog/bookings/[code]/route';
import { contactOpen } from '@/lib/contactWindow';
import { moderate } from '@/services/conversation/moderation';

const KEY = 'm'.repeat(40), H = 3_600_000;
const asGuest = async (body: object, email = 'ana@x.com', code = 'NG-1') => { const r = await guest(new NextRequest('http://c.test/x', { method: 'POST', body: JSON.stringify({ email, action: 'send', ...body }) }), { params: Promise.resolve({ code }) }); return { status: r.status, body: await r.json() }; };
const asPanel = async (body: object, key = KEY) => { const r = await panel(new NextRequest('http://c.test/x', { method: 'POST', headers: { 'x-service-key': key }, body: JSON.stringify({ operatorId: 'op-A', userId: 3, code: 'NG-1', action: 'send', ...body }) })); return { status: r.status, body: await r.json() }; };
const see = async (q: string) => { const r = await list(new NextRequest(`http://c.test/x?${q}`, { headers: { 'x-service-key': KEY } })); return r.json(); };

beforeEach(() => {
  process.env.CMS_MESSAGES_SERVICE_KEY = KEY;
  state.cases = []; state.messages = []; state.notifications = []; state.availabilitySlots = [];
  const experience = { title: 'Escuna', operatorId: 'op-A', images: [], operator: { phone: '+55 22 99999-0000' }, country: { code: 'BR' } };
  state.bookings = [{ id: 1, bookingCode: 'NG-1', customerName: 'Ana', customerEmail: 'ana@x.com', status: 'CONFIRMED', checkedInAt: null, guests: 2, date: new Date(Date.now() + 30 * H), experience }];
});

describe('ocultar el contacto', () => {
  const hide = (t: string, open = false) => moderate(t, 'pt', { contactOpen: open });
  it('teléfonos, correos, enlaces, redes y números escritos con letras', () => {
    for (const t of ['me chama 22 99999-0000', '(22) 9 9999 0000', '+55 22 999990000', 'ana.mar@gmail.com', 'ana arroba gmail ponto com', 'veja www.escuna.com.br/x', 'escuna.com.br', 'insta @escuna_mar', 'dois dois nove nove nove oito sete meia cinco'])
      expect([t, hide(t).hidContact, hide(t).text.includes('[contato oculto]')]).toEqual([t, true, true]);
  });
  it('deja en paz fechas, horas, precios y frases normales', () => {
    for (const t of ['Saímos dia 28/12/2026 às 10:30', 'Custa R$ 1.200,00 para 4 pessoas', 'Somos 2 adultos e 3 crianças de 8 e 10 anos', 'Chegue às 09:30. Leve toalha.Obrigado', 'Reserva NV-R3LC28', 'Pode pagar em Pix ou dinheiro no dia'])
      expect([t, hide(t)]).toEqual([t, { text: t, hidContact: false, outside: false }]);
  });
  it('señala la propuesta de cerrar por fuera, no el pago en el destino', () => {
    for (const t of ['Cancela aqui que faço mais barato', 'Se cancelar e reservar direto comigo tem desconto', 'fazemos por fora', 'reserva directo con nosotros', 'sem a plataforma sai melhor']) expect([t, hide(t).outside]).toEqual([t, true]);
    expect(hide('Se o tempo piorar, a gente cancela e avisa').outside).toBe(false);
  });
  it('desde 2 h antes ya no hace falta ocultar', () => expect(hide('22 99999-0000', true).hidContact).toBe(false));
});

describe('conversación de la reserva', () => {
  it('ida y vuelta; cada mensaje avisa al otro, sin repetir si escribe varios seguidos', async () => {
    expect((await asGuest({ text: ' Posso levar criança de 8 anos? ' })).status).toBe(200);
    await asGuest({ text: 'Ela sabe nadar' });
    const r = await asPanel({ text: 'Pode sim!' });
    expect(r.body.thread.messages.map((m: any) => [m.from, m.text, m.mine])).toEqual([['GUEST', 'Posso levar criança de 8 anos?', false], ['GUEST', 'Ela sabe nadar', false], ['OPERATOR', 'Pode sim!', true]]);
    expect(state.notifications.map((n: any) => `${n.event}:${n.recipientRole}`)).toEqual(['MESSAGE_RECEIVED:OPERATOR', 'MESSAGE_RECEIVED:GUEST']);
    expect(state.cases).toHaveLength(1);
    expect(state.cases[0].firstReplyAt).toBeInstanceOf(Date);
  });
  it('el teléfono nunca se guarda; queda una nota que solo ve NativaGo', async () => {
    const r = await asPanel({ text: 'Cancela e fala direto comigo: 22 99999-0000' });
    expect(r.body).toMatchObject({ hidContact: true, outside: true });
    expect(JSON.stringify(state.messages)).not.toContain('99999');
    const g = await asGuest({ action: 'read' });
    expect(g.body.thread.messages).toHaveLength(1);
    expect((await see('operatorId=op-A&code=NG-1&userId=3')).thread.messages).toHaveLength(1);
    expect((await see('code=NG-1&userId=9')).thread.messages.map((m: any) => m.from)).toEqual(['OPERATOR', 'SYSTEM']);
    expect((await see('operatorId=op-A')).conversations[0]).not.toHaveProperty('flagged');
    expect((await see('')).conversations[0].flagged).toBe(true);
  });
  it('correo ajeno, reserva ajena, clave errada o NativaGo sin decirlo: no', async () => {
    expect((await asGuest({ text: 'oi' }, 'otro@x.com')).status).toBe(404);
    expect((await asPanel({ text: 'oi', operatorId: 'op-B' })).status).toBe(404);
    expect((await asPanel({ text: 'oi' }, 'x'.repeat(40))).status).toBe(401);
    expect((await asPanel({ text: 'oi', operatorId: undefined })).status).toBe(400);
    expect(state.messages).toHaveLength(0);
  });
  it('vacío, muy largo, demasiados, cancelada o pasada', async () => {
    expect((await asGuest({ text: '  ' })).body.error).toBe('empty');
    expect((await asGuest({ text: 'a'.repeat(1001) })).body.error).toBe('too_long');
    for (let i = 0; i < 15; i++) await asPanel({ text: `m${i}` });
    expect((await asPanel({ text: 'más' })).status).toBe(429);
    state.bookings[0].status = 'CANCELLED';
    expect((await asGuest({ text: 'oi' })).body.error).toBe('closed');
    expect((await asGuest({ action: 'read' })).body.thread.canWrite).toBe(false);
    state.bookings[0].status = 'CONFIRMED'; state.bookings[0].date = new Date(Date.now() - 49 * H);
    expect((await asGuest({ text: 'oi' })).body.error).toBe('closed');
  });
  it('cada quien borra solo lo suyo', async () => {
    await asGuest({ text: 'algo privado' });
    const id = state.messages[0].id;
    await asPanel({ action: 'remove', messageId: id });
    expect(state.messages[0].body).toBe('algo privado');
    expect((await asGuest({ action: 'remove', messageId: id })).body.thread.messages[0]).toMatchObject({ text: '', removed: true });
  });
  it('lista: primero las que esperan respuesta', async () => {
    await asGuest({ text: 'oi' });
    expect((await see('operatorId=op-A')).conversations).toMatchObject([{ bookingCode: 'NG-1', waiting: true, last: { from: 'GUEST', text: 'oi' } }]);
    await asPanel({ text: 'olá' });
    expect((await see('operatorId=op-A')).conversations[0].waiting).toBe(false);
    expect((await see('operatorId=op-B')).conversations).toEqual([]);
  });
});

describe('el teléfono aparece solo desde 2 h antes', () => {
  const T = Date.now(), at = (extra: object) => contactOpen({ status: 'CONFIRMED', date: new Date(T), ...extra } as any, T);
  it('confirmada, dentro de la ventana y con la hora nueva si se atrasó', () => {
    expect([at({ date: new Date(T + 2 * H) }), at({ date: new Date(T + 2 * H + 1) }), at({ date: new Date(T - 2 * H - 1) }), at({ date: new Date(T - 3 * H), delayedTo: new Date(T) }), at({ status: 'CANCELLED' }), at({ status: 'PENDING' })]).toEqual([true, false, false, true, false, false]);
  });
  it('la reserva del viajero lo respeta', async () => {
    const phone = async () => (await (await detail(new NextRequest('http://c.test/x?email=ana@x.com'), { params: Promise.resolve({ code: 'NG-1' }) })).json()).operatorPhone;
    expect(await phone()).toBeNull();
    state.bookings[0].date = new Date(Date.now() + H);
    expect(await phone()).toBe('+55 22 99999-0000');
  });
});
