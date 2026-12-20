import { afterEach, describe, expect, it } from 'vitest';
import { bookingLinkToken, guestLinks } from '@/lib/bookingLink';
import { createDecipheriv } from 'node:crypto';

// CONTRATO con el sitio público (Proyecto_astro_ngo_v1/src/infrastructure/booking/link-token.ts):
// base64url( iv[12] | cifrado | tag[16] ) de {"c": código, "e": correo, "x": vence (segundos)}, AES-256-GCM.
// Si alguno de los dos lados cambia el formato, esta prueba falla.
function decryptLinkToken(token: string, keyB64: string, nowSec: number): { code: string; email: string } | null {
  try {
    const raw = Buffer.from(token, 'base64url');
    const d = createDecipheriv('aes-256-gcm', Buffer.from(keyB64, 'base64'), raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(raw.length - 16));
    const p = JSON.parse(Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString('utf8'));
    return p.x >= nowSec ? { code: p.c, email: p.e } : null;
  } catch { return null; }
}

const KEY = Buffer.alloc(32, 7).toString('base64');
afterEach(() => { delete process.env.BOOKING_LINK_KEY; delete process.env.GUEST_SITE_URL; });

describe('enlace del correo del viajero', () => {
  it('el token del CMS lo descifra el sitio (mismo formato) y vence a los 30 días', () => {
    process.env.BOOKING_LINK_KEY = KEY;
    const now = 1_800_000_000_000;
    const t = bookingLinkToken('NV-7K2Q9A', 'maria@example.com', now)!;
    expect(decryptLinkToken(t, KEY, now / 1000)).toEqual({ code: 'NV-7K2Q9A', email: 'maria@example.com' });
    expect(decryptLinkToken(t, KEY, now / 1000 + 30 * 86400 + 1)).toBeNull();
    expect(t).not.toContain('maria');
  });
  it('con GUEST_SITE_URL los enlaces van al sitio público, con token, a la reserva y a valorar', () => {
    process.env.BOOKING_LINK_KEY = KEY;
    process.env.GUEST_SITE_URL = 'https://nativago.com.br/';
    const l = guestLinks({ code: 'NV-7K2Q9A', email: 'maria@example.com', mvpBase: 'https://mvp.test' });
    expect(l.voucherUrl).toMatch(/^https:\/\/nativago\.com\.br\/reserva\/NV-7K2Q9A\/\?t=[A-Za-z0-9_-]+$/);
    expect(l.reviewUrl).toMatch(/^https:\/\/nativago\.com\.br\/reserva\/NV-7K2Q9A\/avaliar\/\?t=/);
    expect(l.voucherUrl).not.toContain('maria');
  });
  it('sin clave: enlace al sitio sin token (pedirá el correo); sin GUEST_SITE_URL: como antes (Marketplace)', () => {
    process.env.GUEST_SITE_URL = 'https://nativago.com.br';
    expect(guestLinks({ code: 'NV-1', email: 'a@b.co', mvpBase: null }).voucherUrl).toBe('https://nativago.com.br/reserva/NV-1/');
    delete process.env.GUEST_SITE_URL;
    expect(guestLinks({ code: 'NV-1', email: 'a@b.co', mvpBase: 'https://mvp.test' })).toEqual({ voucherUrl: 'https://mvp.test/mis-reservas/NV-1', reviewUrl: 'https://mvp.test/calificar/NV-1' });
    expect(() => guestLinks({ code: 'NV-1', email: 'a@b.co', mvpBase: null })).toThrow('MVP_PUBLIC_URL');
  });
  it('clave mal configurada (no 32 bytes): sin token, nunca un token inválido', () => {
    process.env.BOOKING_LINK_KEY = 'corta';
    expect(bookingLinkToken('NV-1', 'a@b.co')).toBeNull();
  });
});
