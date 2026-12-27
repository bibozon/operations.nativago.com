import { NextRequest, NextResponse } from 'next/server';
import { safeEqual } from '@/lib/secureCompare';
import { ensureOwner } from '@/services/admin/owner';

// SERVICIO A SERVICIO: la llama `auth` cuando un correo SIN cuenta pide «redefinir senha». Misma clave y mismas reglas
// que /api/internal/password (CMS_AUTH_SERVICE_KEY ≥ 32, tiempo constante; sin clave, 404).
//   POST { email } → { ok: true, ready } · ready = existe la cuenta del dueño (OWNER_EMAIL) para ese correo
export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  const key = process.env.CMS_AUTH_SERVICE_KEY ?? '';
  if (key.length < 32) return NextResponse.json({ ok: false }, { status: 404 });
  if (!safeEqual(req.headers.get('x-service-key'), key)) return NextResponse.json({ ok: false }, { status: 401 });
  const body = await req.json().catch(() => null);
  return NextResponse.json({ ok: true, ready: await ensureOwner(body?.email) });
}
