import { timingSafeEqual } from 'node:crypto';

// Compara claves y tokens en tiempo constante: un `===` deja medir cuántos caracteres
// coinciden y adivinar una clave de servicio de a poco. Vacíos o ausentes nunca coinciden.
export function safeEqual(given: string | null | undefined, expected: string | null | undefined): boolean {
  if (!given || !expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
