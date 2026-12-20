import { describe, expect, it } from 'vitest';
import { hasValidServerKey } from '@/lib/serverKey';

const KEY = 'o'.repeat(40);
const h = (init: Record<string, string> = {}) => new Headers(init);
const env = (e: Record<string, string>) => e as unknown as NodeJS.ProcessEnv;

describe('listados de reservas (nombre, correo y teléfono de viajeros)', () => {
  it('con la clave correcta (Bearer o header legado) se entregan', () => {
    expect(hasValidServerKey(h({ authorization: `Bearer ${KEY}` }), env({ CMS_ORDERS_API_KEY: KEY, NODE_ENV: 'production' }))).toBe(true);
    expect(hasValidServerKey(h({ 'x-internal-api-key': KEY }), env({ INTERNAL_API_KEY: KEY, NODE_ENV: 'production' }))).toBe(true);
  });
  it('clave incorrecta o ausente: no', () => {
    expect(hasValidServerKey(h({ authorization: 'Bearer otra' }), env({ CMS_ORDERS_API_KEY: KEY, NODE_ENV: 'production' }))).toBe(false);
    expect(hasValidServerKey(h(), env({ CMS_ORDERS_API_KEY: KEY, NODE_ENV: 'development' }))).toBe(false);
  });
  it('sin claves configuradas, en Vercel (Preview incluido) queda CERRADO', () => {
    expect(hasValidServerKey(h(), env({ NODE_ENV: 'production', VERCEL: '1', VERCEL_ENV: 'preview' }))).toBe(false);
    expect(hasValidServerKey(h(), env({ NODE_ENV: 'production' }))).toBe(false);
    expect(hasValidServerKey(h(), env({ NODE_ENV: 'development', VERCEL: '1' }))).toBe(false);
  });
  it('única excepción: `next dev` local sin ninguna clave', () => {
    expect(hasValidServerKey(h(), env({ NODE_ENV: 'development' }))).toBe(true);
  });
});
