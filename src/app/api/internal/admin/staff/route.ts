import { NextRequest } from 'next/server';
import { createSupport, listStaff, removeSupport } from '@/services/admin/staff';
import { adminGuard, out } from '../guard';

// Usuarios de la plataforma para el panel nuevo (J7, solo superadmin). GET → soporte y superadmins;
// POST { name, email } → crea soporte (contraseña aleatoria; la persona crea la suya); DELETE ?userId=&actorUserId=.
export const runtime = 'nodejs';
const STATUS = { invalid: 400, email_taken: 409, not_found: 404, not_support: 409, self: 409, in_use: 409 } as const;
const toInt = (v: string | null) => (v && /^\d{1,10}$/.test(v) ? Number(v) : null);

export async function GET(req: NextRequest) {
  const denied = adminGuard(req);
  if (denied) return denied;
  return out({ ok: true, staff: await listStaff() });
}

export async function POST(req: NextRequest) {
  const denied = adminGuard(req);
  if (denied) return denied;
  const r = await createSupport(((await req.json().catch(() => null)) as Record<string, unknown> | null) ?? {});
  if (!r.ok) return out({ ok: false, error: r.error }, STATUS[r.error]);
  console.log(`[internal/admin/staff] soporte creado (userId=${r.user.userId})`);
  return out({ ok: true, user: r.user }, 201);
}

export async function DELETE(req: NextRequest) {
  const denied = adminGuard(req);
  if (denied) return denied;
  const userId = toInt(req.nextUrl.searchParams.get('userId'));
  if (userId === null) return out({ ok: false, error: 'invalid' }, 400);
  const r = await removeSupport({ userId, actorUserId: toInt(req.nextUrl.searchParams.get('actorUserId')) });
  if (!r.ok) return out({ ok: false, error: r.error }, STATUS[r.error]);
  console.log(`[internal/admin/staff] soporte quitado (userId=${userId})`);
  return out({ ok: true });
}
