import { NextRequest, NextResponse } from 'next/server';
import { safeEqual } from '@/lib/secureCompare';
import type { AuditActor } from '@/lib/auditLog';

// Rutas de SERVICIO A SERVICIO de actividades (J3). Las llama el servicio `activities` del panel nuevo con el
// operador que corresponde a la sesión (gerente: el suyo). Clave propia: `x-service-key` = CMS_ACTIVITIES_SERVICE_KEY
// (≥ 32), en tiempo constante; sin la variable, 404.
export function activitiesGuard(req: NextRequest): NextResponse | null {
  const key = process.env.CMS_ACTIVITIES_SERVICE_KEY ?? '';
  if (key.length < 32) return NextResponse.json({ ok: false, error: 'not_found' }, { status: 404 });
  return safeEqual(req.headers.get('x-service-key'), key) ? null : NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
}

export const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
export const out = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } });

const STATUS: Record<string, number> = {
  invalid: 400, invalid_city: 400, invalid_category: 400, photo_type: 400, photo_size: 400, slot_past: 400,
  not_found: 404, not_approved: 409, too_many_photos: 409, slot_exists: 409, has_bookings: 409, photo_upload: 502,
};
export const fail = (r: { error: string } & Record<string, unknown>) => out({ ok: false, ...r }, STATUS[r.error] ?? 400);

/** Quién hizo el cambio, para el historial (ExperienceAuditLog). Lo manda el panel desde la sesión verificada. */
export function actorFrom(raw: unknown): AuditActor {
  const a = (raw ?? {}) as Record<string, unknown>;
  const userId = typeof a.userId === 'number' && Number.isInteger(a.userId) ? a.userId : null;
  const email = typeof a.email === 'string' ? a.email.slice(0, 254) : null;
  const role = typeof a.role === 'string' ? `panel:${a.role.slice(0, 30)}` : 'panel';
  return { userId, email, role };
}
