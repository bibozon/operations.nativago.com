// Usuarios de la plataforma (soporte y superadmin), para el superadmin del panel nuevo (J7).
//  - Crear soporte: cuenta con contraseña ALEATORIA que nadie conoce; la persona crea la suya con «redefinir senha».
//    (El CMS actual mostraba una contraseña temporal en pantalla; aquí nunca se muestra ni se envía.)
//  - Quitar soporte: se borra la cuenta (un usuario de soporte no tiene operador ni membresías; nada lo referencia).
//    Así no puede recuperar el acceso con «Esqueci minha senha». Un superadmin no se quita por aquí.
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import prisma from '@/lib/db';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export interface StaffUser { userId: number; name: string; email: string; role: 'SUPPORT' | 'SUPERADMIN'; createdAt: string }
export type StaffError = 'invalid' | 'email_taken' | 'not_found' | 'not_support' | 'self' | 'in_use';

export async function listStaff(): Promise<StaffUser[]> {
  const rows = await prisma.user.findMany({
    where: { role: { in: ['SUPPORT', 'SUPERADMIN'] } },
    select: { id: true, name: true, email: true, role: true, createdAt: true },
    orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
  });
  return rows.map((u) => ({ userId: u.id, name: u.name, email: u.email, role: u.role as StaffUser['role'], createdAt: u.createdAt.toISOString() }));
}

export async function createSupport(raw: { name?: unknown; email?: unknown }): Promise<{ ok: true; user: StaffUser } | { ok: false; error: StaffError }> {
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 100) : '';
  const email = typeof raw.email === 'string' ? raw.email.trim().toLowerCase().slice(0, 254) : '';
  if (name.length < 2 || !EMAIL_RE.test(email)) return { ok: false, error: 'invalid' };
  if (await prisma.user.findUnique({ where: { email } })) return { ok: false, error: 'email_taken' };
  const password = await bcrypt.hash(randomBytes(32).toString('base64url'), 12);
  try {
    const u = await prisma.user.create({ data: { name, email, password, role: 'SUPPORT' } });
    return { ok: true, user: { userId: u.id, name: u.name, email: u.email, role: 'SUPPORT', createdAt: u.createdAt.toISOString() } };
  } catch (e) {
    if (typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002') return { ok: false, error: 'email_taken' };
    throw e;
  }
}

export async function removeSupport(args: { userId: number; actorUserId: number | null }): Promise<{ ok: true } | { ok: false; error: StaffError }> {
  if (args.actorUserId !== null && args.actorUserId === args.userId) return { ok: false, error: 'self' };
  const u = await prisma.user.findUnique({ where: { id: args.userId }, select: { id: true, role: true, operator: { select: { id: true } }, operatorMemberships: { select: { id: true } } } });
  if (!u) return { ok: false, error: 'not_found' };
  if (u.role !== 'SUPPORT') return { ok: false, error: 'not_support' };
  if (u.operator || u.operatorMemberships.length > 0) return { ok: false, error: 'in_use' };
  await prisma.user.delete({ where: { id: u.id } });
  return { ok: true };
}
