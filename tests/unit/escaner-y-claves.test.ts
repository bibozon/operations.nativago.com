import { describe, expect, it } from 'vitest';
import { extractBookingCode, shouldRetryPending } from '@/lib/checkinQr';
import { safeEqual } from '@/lib/secureCompare';
import { state } from './fakes/db';
import { generateUniqueBookingCode } from '@/lib/bookingCode';

const signed = (claims: object) => `NGC1.k1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.firma`;

describe('escáner del CMS: formatos de QR', () => {
  it('QR de siempre', () => {
    expect(extractBookingCode('NATIVAGO:NV-7K2Q9A')).toBe('NV-7K2Q9A');
    expect(extractBookingCode('  NATIVAGO:NV-7K2Q9A \n')).toBe('NV-7K2Q9A');
  });
  it('QR firmado del panel nuevo: extrae el código de la reserva', () => {
    expect(extractBookingCode(signed({ code: 'NV-7K2Q9A', opr: 'op', sta: 1, exp: 2, pax: 2 }))).toBe('NV-7K2Q9A');
  });
  it('rechaza lo demás', () => {
    for (const bad of ['', 'NATIVAGO:', 'NATIVAGO:<script>', 'https://malo.test', signed({ code: '<b>' }), signed({}), 'NGC1.k1.%%%.x', 'NGB1.k1.a.b', 'x'.repeat(500)]) {
      expect(extractBookingCode(bad), bad).toBeNull();
    }
  });
  it('pendientes: se reintenta red/401/429/5xx, no un rechazo definitivo', () => {
    for (const s of [null, 401, 429, 500, 503]) expect(shouldRetryPending(s)).toBe(true);
    for (const s of [400, 403, 404, 409]) expect(shouldRetryPending(s)).toBe(false);
  });
});

describe('comparación segura y códigos', () => {
  it('safeEqual', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual('', '')).toBe(false);
    expect(safeEqual(null, 'x')).toBe(false);
    expect(safeEqual('x', undefined)).toBe(false);
  });
  it('códigos de reserva: formato NV-XXXXXX sin I, O, 0, 1', async () => {
    state.bookings = [];
    const codes = await Promise.all(Array.from({ length: 200 }, () => generateUniqueBookingCode()));
    for (const c of codes) expect(c).toMatch(/^NV-[A-HJ-NP-Z2-9]{6}$/);
    expect(new Set(codes).size).toBeGreaterThan(195);
  });
});
