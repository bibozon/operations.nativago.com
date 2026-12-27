import { afterEach, describe, expect, it, vi } from 'vitest';
import { inlineImages, LOGO_CID } from '@/lib/emailLogo';
import { operatorVerificationNotice } from '@/services/notifications/emailTemplates';
import { mailFrom, sendEmail, testRecipient } from '@/lib/mailer';

const keep = { ...process.env };
afterEach(() => { process.env = { ...keep }; vi.unstubAllGlobals(); });
const send = async (env: Record<string, string>) => {
  process.env = { ...keep, RESEND_API_KEY: 'k', ...env };
  const f = vi.fn(async (..._a: any[]) => new Response('{}'));
  vi.stubGlobal('fetch', f);
  await sendEmail({ to: 'op@exemplo.com', subject: 'Aviso', html: 'h' });
  const b = JSON.parse(f.mock.calls[0][1].body);
  return [b.from, b.to[0], b.subject];
};

describe('envío de correo', () => {
  it('en Preview todo llega al buzón de prueba y dice para quién era', async () => {
    expect(await send({ EMAIL_FROM: 'N <a@b.co>', EMAIL_TEST_TO: 'dono@exemplo.com', VERCEL_ENV: 'preview' })).toEqual(['N <a@b.co>', 'dono@exemplo.com', '[Teste · para op@exemplo.com] Aviso']);
  });
  it('en producción el buzón de prueba se ignora siempre', async () => {
    expect(await send({ EMAIL_FROM: 'N <a@b.co>', EMAIL_TEST_TO: 'dono@exemplo.com', VERCEL_ENV: 'production' })).toEqual(['N <a@b.co>', 'op@exemplo.com', 'Aviso']);
    expect(testRecipient({ EMAIL_TEST_TO: 'no-es-correo' })).toBeNull();
  });
  it('los avisos llevan el logo oficial incrustado', async () => {
    const m = operatorVerificationNotice('approve', { operatorName: 'Mar', email: 'op@exemplo.com', lang: 'pt', panelUrl: 'https://painel.test/', notes: null });
    expect(m.html).toContain(`cid:${LOGO_CID}`);
    expect(inlineImages(m.html)[0].content_id).toBe(LOGO_CID);
    expect(inlineImages('<p>x</p>')).toEqual([]);
  });
  it('sin EMAIL_FROM nunca sale con un dominio ajeno', () => expect(mailFrom({})).not.toContain('nativago.com'));
});
