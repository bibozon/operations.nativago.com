import { NextRequest, NextResponse } from 'next/server';
import { safeEqual } from '@/lib/secureCompare';

// Autenticación de las rutas internas de administración (J7): `x-service-key` = CMS_ADMIN_SERVICE_KEY (≥ 32), en
// tiempo constante; sin la variable, 404. Clave propia: solo la tiene el servicio `admin` del panel nuevo, que decide
// el permiso por la sesión (superadmin / soporte) antes de llamar.
export function adminGuard(req: NextRequest): NextResponse | null {
  const key = process.env.CMS_ADMIN_SERVICE_KEY ?? '';
  if (key.length < 32) return NextResponse.json({ ok: false, error: 'not_found' }, { status: 404 });
  return safeEqual(req.headers.get('x-service-key'), key) ? null : NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
}

export const out = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } });
