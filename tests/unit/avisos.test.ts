import { beforeEach, describe, expect, it, vi } from 'vitest';
import { state } from './fakes/db';

const sent: { to: string; subject: string; html: string }[] = [];
let mailFails = false;
vi.mock('@/lib/mailer', () => ({
  isEmailConfigured: () => true,
  sendEmail: async (m: any) => { if (mailFails) throw new Error('resend caído'); sent.push(m); },
}));
vi.mock('@/services/operator/contract', () => ({ buildOperatorContract: async () => ({ ok: true }) }));

const T = await import('@/services/notifications/emailTemplates');
const { reviewSendAt } = await import('@/services/booking/transitions');
const { scheduleReminders } = await import('@/services/notifications/reminders');
const { applyVerification } = await import('@/services/operator/verification');
const { setExperienceStatus } = await import('@/services/catalog/cms');
const { operatorPanelLink } = await import('@/services/notifications/operatorNotices');

const H = 3_600_000;
const NOW = new Date('2027-01-09T12:00:00Z');
const DATA = {
  bookingCode: 'NG-1', experienceTitle: 'Barco <b>', guestName: 'Ana', guestEmail: 'ana@x.com', guests: 2, date: new Date('2027-01-10T12:00:00Z'),
  timeZone: 'America/Sao_Paulo', operatorName: 'Mar Azul', operatorEmail: 'op@x.com', meetingPoint: 'Cais <do> Centro', reason: null,
  voucherUrl: 'https://site.test/reserva/NG-1/?t=x', reviewUrl: 'https://site.test/reserva/NG-1/avaliar/?t=x', panelUrl: 'https://cms.test', lang: 'pt' as const,
  checkedInAt: new Date('2027-01-10T12:05:00Z'),
};

beforeEach(() => {
  sent.length = 0; mailFails = false; state.notifications = [];
  state.operators = new Map([['opA', { id: 'opA', name: 'Mar Azul', email: 'op@x.com', verificationStatus: 'PENDING', country: { code: 'BR' } }]]);
});

describe('plantillas', () => {
  it('recordatorio: hora local, punto de encuentro, QR; todo escapado', () => {
    const m = T.guestBookingReminder(DATA);
    expect(m.to).toBe('ana@x.com');
    expect(m.subject).toContain('Lembrete');
    expect(m.html).toContain('09:00');
    expect(m.html).toContain('Cais &lt;do&gt; Centro');
    expect(m.html).not.toContain('<b>');
    expect(m.html).toContain('https://site.test/reserva/NG-1/?t=x');
  });
  it('check-in: comprobante con la hora y alerta si no fue la persona', () => {
    const m = T.guestCheckedIn(DATA);
    expect(m.html).toContain('09:05');
    expect(m.html).toContain('Não foi você?');
    expect(T.guestCheckedIn({ ...DATA, lang: 'es' }).html).toContain('¿No fuiste tú?');
    // Grupo incompleto: el viajero ve cuántos y cuánto, para que nadie anote menos (ni cobre más) sin que se note.
    const some = T.guestCheckedIn({ ...DATA, guests: 5, arrived: 4, amountDue: 720, currency: 'BRL' }).html.replace(/\u00a0/g, ' ');
    expect(some).toContain('4 de 5 pessoas');
    expect(some).toContain('R$ 720,00');
  });
  it('cuenta del operador: nota escapada; rechazo sin botón al panel', () => {
    const info = T.operatorVerificationNotice('request_info', { operatorName: 'Mar Azul', email: 'op@x.com', lang: 'pt', panelUrl: 'https://p.test/', notes: 'Envie o <Cadastur>' });
    expect(info.html).toContain('Envie o &lt;Cadastur&gt;');
    expect(info.html).toContain('https://p.test/');
    expect(T.operatorVerificationNotice('reject', { operatorName: 'X', email: 'x@x.com', lang: 'pt', panelUrl: 'https://p.test/', notes: null }).html).not.toContain('https://p.test/');
    expect(T.operatorActivityNotice('PUBLISHED', { operatorName: 'X', email: 'x@x.com', lang: 'pt', panelUrl: null, title: 'Barco' }).subject).toBe('Atividade publicada — Barco');
  });
  it('panel del operador: el nuevo primero, si no el CMS', () => {
    expect(operatorPanelLink({ PANEL_PUBLIC_URL: 'https://painel.test/', CMS_PUBLIC_URL: 'https://cms.test' })).toBe('https://painel.test/');
    expect(operatorPanelLink({ CMS_PUBLIC_URL: 'https://cms.test' })).toBe('https://cms.test/cms/login');
    expect(operatorPanelLink({})).toBeNull();
  });
});

describe('cuándo sale cada aviso', () => {
  it('valoración: 1 h después del fin, nunca antes de ahora ni más de 24 h', () => {
    const start = new Date('2027-01-10T12:00:00Z');
    expect(reviewSendAt(start, 180, start).toISOString()).toBe('2027-01-10T16:00:00.000Z');
    expect(reviewSendAt(start, 0, new Date('2027-01-10T20:00:00Z')).toISOString()).toBe('2027-01-10T20:00:00.000Z');
    expect(reviewSendAt(start, 3 * 24 * 60, start).toISOString()).toBe('2027-01-11T12:00:00.000Z');
  });
  it('recordatorio: próximas 24 h, sin cancelar ni check-in, reservada con 12 h o más', async () => {
    const mk = (id: number, startH: number, createdH: number, extra: any = {}) => ({ id, date: new Date(NOW.getTime() + startH * H), createdAt: new Date(NOW.getTime() + createdH * H), status: 'CONFIRMED', checkedInAt: null, ...extra });
    state.bookings = [
      mk(1, 20, -48), mk(2, 30, -48), mk(3, 10, -1), mk(4, 5, -48, { status: 'CANCELLED' }), mk(5, 2, -48, { checkedInAt: new Date() }), mk(6, -1, -48), mk(7, 24, -48, { status: 'PENDING' }),
    ];
    expect(await scheduleReminders(NOW)).toEqual({ scheduled: 2 });
    expect(state.notifications).toEqual([{ bookingId: 1, event: 'BOOKING_REMINDER', recipientRole: 'GUEST' }, { bookingId: 7, event: 'BOOKING_REMINDER', recipientRole: 'GUEST' }]);
  });
});

describe('avisos al operador', () => {
  it('aprobar y pedir información avisan por correo; marcar listo no; si el correo falla, la acción sigue', async () => {
    expect(await applyVerification({ operatorId: 'opA', action: 'request_info', notes: 'Envie o Cadastur' })).toEqual({ ok: true, status: 'INFO_NEEDED', emailSent: true });
    expect(sent[0]).toMatchObject({ to: 'op@x.com', subject: 'Precisamos de uma informação — NativaGo' });
    expect(sent[0]?.html).toContain('Envie o Cadastur');
    expect(await applyVerification({ operatorId: 'opA', action: 'mark_pending' })).toEqual({ ok: true, status: 'PENDING', emailSent: undefined });
    expect(sent).toHaveLength(1);
    mailFails = true;
    expect(await applyVerification({ operatorId: 'opA', action: 'approve' })).toEqual({ ok: true, status: 'APPROVED', contractGenerated: true, emailSent: false });
    expect(state.operators.get('opA').verificationStatus).toBe('APPROVED');
  });
  it('publicar o rechazar una actividad avisa al operador; volver a revisión no', async () => {
    state.experiences = [{ id: 'e1', title: 'Barco', status: 'PENDING', operatorId: 'opA', operator: { name: 'Mar Azul', email: 'op@x.com', country: { code: 'BR' } } }];
    state.audit = [];
    await setExperienceStatus('e1', 'PUBLISHED', { userId: 2, role: 'SUPPORT' });
    await setExperienceStatus('e1', 'PENDING', { userId: 2, role: 'SUPPORT' });
    expect(sent.map((m) => m.subject)).toEqual(['Atividade publicada — Barco']);
  });
});
