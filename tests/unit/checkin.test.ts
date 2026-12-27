import { beforeEach, describe, expect, it } from 'vitest';
import { state } from './fakes/db';
import { CHECKIN_LATE_MS } from '@/services/booking/window';
import { setAuth } from './fakes/requireRole';
import { POST as internalPost } from '@/app/api/internal/checkin/route';
import { POST as panelPost } from '@/app/api/checkin/route';

const KEY = 'k'.repeat(40);
const H = 3_600_000;
function reset() {
  const op = { isPioneer: true, firstActivatedBookingDate: null };
  state.operators = new Map([['op-A', op]]);
  state.events = []; state.notifications = []; state.delayReads = false;
  const mk = (id: number, code: string, start: number, extra: any = {}) => ({
    id, bookingCode: code, date: new Date(start), status: 'CONFIRMED', checkedInAt: null, guests: 5,
    experience: { title: 'Barco', operatorId: 'op-A', operator: op }, ...extra,
  });
  state.bookings = [
    mk(1, 'NG-OPEN', Date.now() + H), mk(2, 'NG-EARLY', Date.now() + 5 * H), mk(3, 'NG-LATE', Date.now() - 3 * H),
    mk(4, 'NG-CANCEL', Date.now() + H, { status: 'CANCELLED' }),
  ];
}
const req = (body: unknown, key?: string) => new Request('https://cms.test/api/internal/checkin', {
  method: 'POST', headers: { 'content-type': 'application/json', ...(key ? { 'x-service-key': key } : {}) }, body: JSON.stringify(body),
}) as any;
const ok = { bookingCode: 'NG-OPEN', expectedOperatorId: 'op-A', actorUserId: 4 };

beforeEach(() => { reset(); process.env.CMS_SERVICE_KEY = KEY; });

describe('ruta de servicio /api/internal/checkin', () => {
  it('sin clave configurada (o corta) la ruta no existe: 404', async () => {
    delete process.env.CMS_SERVICE_KEY;
    expect((await internalPost(req(ok, KEY))).status).toBe(404);
    process.env.CMS_SERVICE_KEY = 'corta';
    expect((await internalPost(req(ok, 'corta'))).status).toBe(404);
  });
  it('clave ausente o errada: 401; cuerpo inválido: 400', async () => {
    expect((await internalPost(req(ok))).status).toBe(401);
    expect((await internalPost(req(ok, 'x'.repeat(40)))).status).toBe(401);
    expect((await internalPost(req({ bookingCode: 'NG-OPEN' }, KEY))).status).toBe(400);
  });
  it('registra el check-in con historial, aviso y activación del pionero; el segundo es idempotente', async () => {
    const r1 = await internalPost(req(ok, KEY));
    expect(r1.status).toBe(200);
    expect(await r1.json()).toEqual({ ok: true, alreadyCheckedIn: false, arrived: 5, guests: 5 });
    expect(state.events).toHaveLength(1);
    expect(state.events[0]).toMatchObject({ type: 'CHECKED_IN', actorRole: 'PANEL_SERVICE', actorUserId: 4 });
    // Comprobante ya; la valoración queda para después de la actividad (1 h de inicio + 60 min, sin duración en el doble).
    expect(state.notifications.map((n: any) => n.event)).toEqual(['CHECKED_IN', 'REVIEW_REQUEST']);
    expect(state.notifications[0].notBefore).toBeUndefined();
    expect(state.notifications[1].notBefore.getTime()).toBeGreaterThan(Date.now() + 1.9 * H);
    expect(state.operators.get('op-A').firstActivatedBookingDate).toBeInstanceOf(Date);
    const r2 = await internalPost(req(ok, KEY));
    expect(await r2.json()).toEqual({ ok: true, alreadyCheckedIn: true, arrived: 5, guests: 5 });
    expect(state.events).toHaveLength(1);
  });
  it('grupo: llegan 4 de 5 y después el quinto; el número sube, nunca baja ni pasa de lo reservado', async () => {
    const scan = async (arrived?: number) => (await internalPost(req({ ...ok, arrived }, KEY))).json();
    expect(await scan(4)).toEqual({ ok: true, alreadyCheckedIn: false, arrived: 4, guests: 5 });
    expect(state.events[0].reason).toBe('Llegaron 4 de 5');
    expect(await scan(4)).toMatchObject({ alreadyCheckedIn: true, arrived: 4 });
    expect(await scan(2)).toMatchObject({ alreadyCheckedIn: true, arrived: 4 });
    expect(await scan()).toMatchObject({ alreadyCheckedIn: true, arrived: 4 }); // releer sin número no suma a nadie
    expect(await scan(9)).toMatchObject({ alreadyCheckedIn: false, arrived: 5 });
    expect(state.bookings[0].guestsArrived).toBe(5);
    expect(state.events.map((e: any) => e.reason)).toEqual(['Llegaron 4 de 5', 'Llegaron 5 de 5 (antes 4)']);
    // Comprobante nuevo con el número corregido; la valoración se pide una sola vez.
    expect(state.notifications.map((n: any) => n.event)).toEqual(['CHECKED_IN', 'REVIEW_REQUEST', 'CHECKED_IN']);
  });
  it('dos operarios a la vez con números distintos: queda el mayor', async () => {
    state.delayReads = true;
    await Promise.all([4, 5].map((arrived) => internalPost(req({ ...ok, arrived }, KEY))));
    expect(state.bookings[0].guestsArrived).toBe(5);
    expect(state.notifications.filter((n: any) => n.event === 'REVIEW_REQUEST')).toHaveLength(1);
  });
  it('un check-in anterior, sin número, cuenta como todo el grupo', async () => {
    Object.assign(state.bookings[0], { checkedInAt: new Date(), guestsArrived: null });
    expect(await (await internalPost(req({ ...ok, arrived: 3 }, KEY))).json()).toMatchObject({ alreadyCheckedIn: true, arrived: 5 });
  });
  it('otro operador: 404 (no revela que existe); cancelada: 409 cancelled; fuera de ventana: 409 window', async () => {
    expect((await internalPost(req({ ...ok, expectedOperatorId: 'op-B' }, KEY))).status).toBe(404);
    const c = await internalPost(req({ ...ok, bookingCode: 'NG-CANCEL' }, KEY));
    expect(c.status).toBe(409); expect(await c.json()).toEqual({ ok: false, reason: 'cancelled' });
    for (const code of ['NG-EARLY', 'NG-LATE']) {
      const w = await internalPost(req({ ...ok, bookingCode: code }, KEY));
      expect(w.status).toBe(409); expect(await w.json()).toEqual({ ok: false, reason: 'window' });
    }
    expect(state.events).toHaveLength(0);
  });
  it('cierra 15 minutos después de la hora (mismo valor que el panel)', async () => {
    expect(CHECKIN_LATE_MS).toBe(900_000);
    state.bookings[0].date = new Date(Date.now() - 14 * 60_000);
    expect((await internalPost(req(ok, KEY))).status).toBe(200);
    state.bookings[1].date = new Date(Date.now() - 16 * 60_000);
    expect((await internalPost(req({ ...ok, bookingCode: 'NG-EARLY' }, KEY))).status).toBe(409);
  });
  it('leído sin señal a tiempo y recibido después: vale con la hora del escaneo y queda anotado; si no es creíble, no', async () => {
    const at = new Date(Date.now() - 3 * H); // justo a la hora de NG-LATE
    expect((await internalPost(req({ ...ok, bookingCode: 'NG-LATE', scannedAt: at.toISOString() }, KEY))).status).toBe(200);
    expect(+state.bookings[2].checkedInAt).toBe(+at);
    expect(state.events[0].reason).toContain('sin señal');
    state.bookings[1].date = new Date(Date.now() - 13 * H);
    for (const scannedAt of [new Date(Date.now() - 13 * H).toISOString(), new Date(Date.now() + H).toISOString(), 'ayer']) {
      expect((await internalPost(req({ ...ok, bookingCode: 'NG-EARLY', scannedAt }, KEY))).status).toBe(409);
    }
  });
  it('carrera: dos escaneos simultáneos crean UN solo evento y UN solo aviso', async () => {
    state.delayReads = true;
    const [a, b] = await Promise.all([internalPost(req(ok, KEY)), internalPost(req(ok, KEY))]);
    const bodies = [await a.json(), await b.json()];
    expect(bodies.filter((x) => x.alreadyCheckedIn === false)).toHaveLength(1);
    expect(state.events).toHaveLength(1);
    expect(state.notifications).toHaveLength(2);
  });
});

describe('ruta del panel del CMS /api/checkin (compatibilidad)', () => {
  const panel = (code: string) => new Request('https://cms.test/api/checkin', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ bookingCode: code }) }) as any;
  it('mismas respuestas que antes: 200, 403, 404, 409 con sus mensajes', async () => {
    setAuth({ role: 'OPERATOR_AGENCY', userId: 4, operatorId: 'op-A' });
    expect(await (await panelPost(panel('NG-OPEN'))).json()).toEqual({ ok: true, alreadyCheckedIn: false });
    expect((await panelPost(panel('NG-NADA'))).status).toBe(404);
    const early = await panelPost(panel('NG-EARLY'));
    expect(early.status).toBe(409);
    expect((await early.json()).error).toContain('2 horas antes');
    const late = await panelPost(panel('NG-LATE'));
    expect((await late.json()).error).toContain('El check-in ya cerró');
    expect((await (await panelPost(panel('NG-CANCEL'))).json()).error).toContain('cancelada');
    setAuth({ role: 'OPERATOR_AGENCY', userId: 5, operatorId: 'op-B' });
    expect((await panelPost(panel('NG-EARLY'))).status).toBe(403);
    setAuth({ role: 'OPERATOR_AGENCY', userId: 6, operatorId: null });
    expect((await panelPost(panel('NG-EARLY'))).status).toBe(403);
    setAuth({ role: 'SUPPORT', userId: 2, operatorId: null });
    expect((await panelPost(panel('NG-OPEN'))).status).toBe(200);
  });
});
