// Lectura del QR de check-in en el escáner del panel del CMS (/admin/checkin).
// Acepta los dos formatos que pueden traer los clientes:
//  - QR de siempre del CMS: "NATIVAGO:<bookingCode>" (texto plano).
//  - QR de check-in firmado del panel nuevo (nativago-paneles, servicio checkin-pass):
//    "NGC1.<kid>.<claims base64url>.<firma>". Aquí solo se extrae el código de la reserva;
//    la decisión (reserva del operador, no cancelada, dentro de la ventana) la toma el
//    servidor en /api/checkin, igual que con el QR de siempre. La firma la verifica el
//    panel nuevo; este escáner no necesita la clave.

const LEGACY_PREFIX = 'NATIVAGO:';
const SIGNED_PREFIX = 'NGC1';
const CODE_RE = /^[A-Z0-9-]{4,32}$/;
const MAX_QR_LENGTH = 400;

function base64UrlDecode(s: string): string {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  return atob(b64);
}

export function extractBookingCode(qrText: string): string | null {
  const text = (qrText ?? '').trim();
  if (!text || text.length > MAX_QR_LENGTH) return null;

  if (text.startsWith(LEGACY_PREFIX)) {
    const code = text.slice(LEGACY_PREFIX.length).trim();
    return CODE_RE.test(code) ? code : null;
  }

  const parts = text.split('.');
  if (parts.length === 4 && parts[0] === SIGNED_PREFIX) {
    try {
      const claims = JSON.parse(base64UrlDecode(parts[2])) as { code?: unknown };
      return typeof claims.code === 'string' && CODE_RE.test(claims.code) ? claims.code : null;
    } catch {
      return null;
    }
  }
  return null;
}

// ¿Conviene reintentar un check-in pendiente (hecho sin señal) según la respuesta del servidor?
// Sí ante fallas de red, sesión vencida (401) o error del servidor (5xx). No ante un rechazo
// definitivo (reserva cancelada, vencida, de otro operador, inexistente): reintentarlo sería en vano.
export function shouldRetryPending(status: number | null): boolean {
  return status === null || status === 401 || status === 429 || status >= 500;
}
