// Equipo de un operador (J5): listar, invitar, cambiar papel y quitar. UNA implementación para la ruta interna que usa
// el panel nuevo. El CMS sigue siendo el único que escribe en User/OperatorMember.
// Reglas:
//  - Invitar crea la cuenta con una contraseña ALEATORIA que nadie conoce (bcrypt 12): el invitado elige la suya con
//    «redefinir senha» (el enlace llega a su correo y muere al usarlo). Nunca se muestra ni se envía una contraseña.
//  - Un correo que ya tiene cuenta no se invita: el panel aún no maneja una persona en dos operadores (fallo cerrado).
//  - El dueño (Operator.userId, quien registró el operador) no se quita ni se baja de papel: nunca queda sin acceso.
//  - Nadie se quita a sí mismo (lo hace otro gerente). Quitar a alguien también cambia su contraseña por una aleatoria:
//    sus sesiones del panel nuevo caen al instante (huella `pv`).
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import prisma from '@/lib/db';

export type TeamRole = 'ADMIN' | 'STAFF';
export type TeamError = 'invalid' | 'not_found' | 'email_taken' | 'owner' | 'self';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ROLES = new Set<TeamRole>(['ADMIN', 'STAFF']);

export interface TeamMember { userId: number; name: string | null; email: string; role: TeamRole; isOwner: boolean }
export interface TeamView { operator: { id: string; name: string; type: string }; members: TeamMember[] }

const unusablePassword = () => bcrypt.hash(randomBytes(32).toString('base64url'), 12);

export function parseInvite(raw: Record<string, unknown>):
  { ok: true; value: { email: string; name: string; role: TeamRole } } | { ok: false } {
  const email = typeof raw.email === 'string' ? raw.email.trim().toLowerCase().slice(0, 254) : '';
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 100) : '';
  const role = raw.role as TeamRole;
  if (!EMAIL_RE.test(email) || name.length < 2 || !ROLES.has(role)) return { ok: false };
  return { ok: true, value: { email, name, role } };
}

export async function listTeam(operatorId: string): Promise<TeamView | null> {
  const op = await prisma.operator.findUnique({
    where: { id: operatorId },
    select: { id: true, name: true, type: true, userId: true, members: { select: { role: true, user: { select: { id: true, name: true, email: true } } } } },
  });
  if (!op) return null;
  const members = op.members
    .map((m) => ({ userId: m.user.id, name: m.user.name, email: m.user.email, role: m.role as TeamRole, isOwner: m.user.id === op.userId }))
    .sort((a, b) => Number(b.isOwner) - Number(a.isOwner) || (a.role === b.role ? (a.name ?? '').localeCompare(b.name ?? '') : a.role === 'ADMIN' ? -1 : 1));
  return { operator: { id: op.id, name: op.name, type: op.type }, members };
}

export async function inviteMember(args: { operatorId: string; email: string; name: string; role: TeamRole }):
  Promise<{ ok: true; member: TeamMember; operatorName: string } | { ok: false; error: TeamError }> {
  const op = await prisma.operator.findUnique({ where: { id: args.operatorId }, select: { id: true, name: true, type: true } });
  if (!op) return { ok: false, error: 'not_found' };
  if (await prisma.user.findUnique({ where: { email: args.email } })) return { ok: false, error: 'email_taken' };
  const password = await unusablePassword();
  try {
    const user = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { name: args.name, email: args.email, password, role: op.type === 'FREELANCE' ? 'OPERATOR_FREELANCE' : 'OPERATOR_AGENCY' },
      });
      await tx.operatorMember.create({ data: { operatorId: op.id, userId: user.id, role: args.role } });
      return user;
    });
    return { ok: true, operatorName: op.name, member: { userId: user.id, name: user.name, email: user.email, role: args.role, isOwner: false } };
  } catch (e) {
    if (typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002') return { ok: false, error: 'email_taken' };
    throw e;
  }
}

async function guard(operatorId: string, userId: number, actorUserId: number | null) {
  const op = await prisma.operator.findUnique({ where: { id: operatorId }, select: { userId: true } });
  if (!op) return { ok: false as const, error: 'not_found' as const };
  const member = await prisma.operatorMember.findUnique({ where: { operatorId_userId: { operatorId, userId } } });
  if (!member) return { ok: false as const, error: 'not_found' as const };
  if (op.userId === userId) return { ok: false as const, error: 'owner' as const };
  if (actorUserId !== null && actorUserId === userId) return { ok: false as const, error: 'self' as const };
  return { ok: true as const, member };
}

export async function changeRole(args: { operatorId: string; userId: number; role: TeamRole; actorUserId: number | null }):
  Promise<{ ok: true } | { ok: false; error: TeamError }> {
  if (!ROLES.has(args.role)) return { ok: false, error: 'invalid' };
  const g = await guard(args.operatorId, args.userId, args.actorUserId);
  if (!g.ok) return g;
  await prisma.operatorMember.update({ where: { id: g.member.id }, data: { role: args.role } });
  return { ok: true };
}

export async function removeMember(args: { operatorId: string; userId: number; actorUserId: number | null }):
  Promise<{ ok: true } | { ok: false; error: TeamError }> {
  const g = await guard(args.operatorId, args.userId, args.actorUserId);
  if (!g.ok) return g;
  const password = await unusablePassword();
  await prisma.$transaction(async (tx) => {
    await tx.operatorMember.delete({ where: { id: g.member.id } });
    // Sus sesiones del panel nuevo caen (la huella de la contraseña cambia). La cuenta queda (historial de reservas).
    await tx.user.update({ where: { id: args.userId }, data: { password } });
  });
  return { ok: true };
}
