import { createCipheriv, randomBytes } from 'node:crypto';

// ENLACE SEGURO DEL CORREO DEL VIAJERO: /reserva/<código>/?t=<token> en el sitio público (Astro).
// Abre la reserva y su QR de check-in sin volver a escribir el correo. El token va CIFRADO
// (AES-256-GCM): el correo no queda legible en la URL. Vence a los 30 días. La clave
// BOOKING_LINK_KEY (32 bytes en base64) la comparten solo este CMS y el servidor del sitio.
// Mismo formato que Proyecto_astro_ngo_v1/src/infrastructure/booking/link-token.ts:
// base64url( iv[12] | cifrado | tag[16] ) de {"c": código, "e": correo, "x": vence (segundos)}.

export const LINK_TTL_SECONDS = 30 * 24 * 60 * 60;

function key(): Buffer | null {
  const raw = (process.env.BOOKING_LINK_KEY ?? '').trim();
  if (!raw) return null;
  const k = Buffer.from(raw, 'base64');
  return k.length === 32 ? k : null;
}

export function bookingLinkToken(code: string, email: string, nowMs = Date.now()): string | null {
  const k = key();
  if (!k) return null;
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', k, iv);
  const payload = JSON.stringify({ c: code, e: email, x: Math.floor(nowMs / 1000) + LINK_TTL_SECONDS });
  const body = Buffer.concat([c.update(payload, 'utf8'), c.final()]);
  return Buffer.concat([iv, body, c.getAuthTag()]).toString('base64url');
}

// Enlaces del viajero. Con GUEST_SITE_URL (sitio público Astro) van a ese sitio con token;
// sin ella se mantiene el comportamiento anterior (Marketplace, MVP_PUBLIC_URL).
export function guestLinks(params: { code: string; email: string; mvpBase: string | null }): { voucherUrl: string; reviewUrl: string } {
  const site = (process.env.GUEST_SITE_URL ?? '').trim().replace(/\/+$/, '');
  const code = encodeURIComponent(params.code);
  if (site) {
    const t = bookingLinkToken(params.code, params.email);
    const q = t ? `?t=${t}` : '';
    return { voucherUrl: `${site}/reserva/${code}/${q}`, reviewUrl: `${site}/reserva/${code}/avaliar/${q}` };
  }
  if (!params.mvpBase) throw new Error('MVP_PUBLIC_URL no configurada — no se puede armar el enlace del correo');
  return { voucherUrl: `${params.mvpBase}/mis-reservas/${code}`, reviewUrl: `${params.mvpBase}/calificar/${code}` };
}
