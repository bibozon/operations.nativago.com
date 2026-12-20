import { safeEqual } from '@/lib/secureCompare';

// Autenticación servidor-a-servidor (Marketplace → CMS) para los listados de reservas.
// Acepta el header legado x-internal-api-key (INTERNAL_API_KEY) y el Bearer
// CMS_ORDERS_API_KEY, comparados en tiempo constante.
// Estas respuestas llevan nombre, correo y teléfono de viajeros: sin clave válida NO se
// entregan en ningún entorno desplegado (Preview incluido). Única excepción: `next dev`
// en el equipo del desarrollador, fuera de Vercel y sin ninguna clave configurada.
export function hasValidServerKey(headers: Headers, env: NodeJS.ProcessEnv = process.env): boolean {
  const legacyKey = headers.get('x-internal-api-key');
  const bearerKey = headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (safeEqual(legacyKey, env.INTERNAL_API_KEY) || safeEqual(bearerKey, env.CMS_ORDERS_API_KEY)) return true;
  const anyKeyConfigured = Boolean(env.INTERNAL_API_KEY || env.CMS_ORDERS_API_KEY);
  return !anyKeyConfigured && env.NODE_ENV === 'development' && !env.VERCEL;
}
