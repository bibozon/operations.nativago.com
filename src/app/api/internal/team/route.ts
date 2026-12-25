import { NextRequest, NextResponse } from 'next/server';
import { safeEqual } from '@/lib/secureCompare';
import { changeRole, inviteMember, listTeam, parseInvite, removeMember, type TeamRole } from '@/services/operator/team';

// Ruta de SERVICIO A SERVICIO para el equipo de un operador (J5). La llama el servicio `team` del panel nuevo con el
// operador que corresponde a la sesión (gerente: el suyo; superadmin: el que elija). El CMS aplica las reglas
// (dueño intocable, nadie se quita a sí mismo, correo ya usado) y es el único que escribe.
// Autenticación: `x-service-key` = CMS_TEAM_SERVICE_KEY (≥ 32), en tiempo constante; sin la variable, 404.
//   GET    ?operatorId=                                         → operador + miembros
//   POST   { operatorId, email, name, role: ADMIN|STAFF }       → invita (cuenta con contraseña aleatoria)
//   PATCH  { operatorId, userId, role, actorUserId }            → cambia el papel
//   DELETE ?operatorId=&userId=&actorUserId=                    → quita del equipo

export const runtime = 'nodejs';
const MIN_KEY_LENGTH = 32;
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const STATUS = { invalid: 400, not_found: 404, email_taken: 409, owner: 409, self: 409 } as const;

const out = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } });
const bad = (error: keyof typeof STATUS | 'unauthorized', status?: number) => out({ ok: false, error }, status ?? (error === 'unauthorized' ? 401 : STATUS[error]));
const intOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : typeof v === 'string' && /^\d{1,10}$/.test(v) ? Number(v) : null);

function guard(req: NextRequest): NextResponse | null {
  const key = process.env.CMS_TEAM_SERVICE_KEY ?? '';
  if (key.length < MIN_KEY_LENGTH) return out({ ok: false, error: 'not_found' }, 404);
  return safeEqual(req.headers.get('x-service-key'), key) ? null : bad('unauthorized');
}

export async function GET(req: NextRequest) {
  const denied = guard(req);
  if (denied) return denied;
  const operatorId = req.nextUrl.searchParams.get('operatorId') ?? '';
  if (!ID_RE.test(operatorId)) return bad('invalid');
  const team = await listTeam(operatorId);
  return team ? out({ ok: true, ...team }) : bad('not_found');
}

export async function POST(req: NextRequest) {
  const denied = guard(req);
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const operatorId = typeof body?.operatorId === 'string' ? body.operatorId : '';
  const parsed = body ? parseInvite(body) : { ok: false as const };
  if (!ID_RE.test(operatorId) || !parsed.ok) return bad('invalid');
  const r = await inviteMember({ operatorId, ...parsed.value });
  if (!r.ok) return bad(r.error);
  console.log(`[internal/team] miembro invitado (operatorId=${operatorId}, userId=${r.member.userId}, role=${r.member.role})`);
  return out({ ok: true, member: r.member, operatorName: r.operatorName }, 201);
}

export async function PATCH(req: NextRequest) {
  const denied = guard(req);
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const operatorId = typeof body?.operatorId === 'string' ? body.operatorId : '';
  const userId = intOrNull(body?.userId);
  if (!ID_RE.test(operatorId) || userId === null) return bad('invalid');
  const r = await changeRole({ operatorId, userId, role: body?.role as TeamRole, actorUserId: intOrNull(body?.actorUserId) });
  return r.ok ? out({ ok: true }) : bad(r.error);
}

export async function DELETE(req: NextRequest) {
  const denied = guard(req);
  if (denied) return denied;
  const q = req.nextUrl.searchParams;
  const operatorId = q.get('operatorId') ?? '';
  const userId = intOrNull(q.get('userId'));
  if (!ID_RE.test(operatorId) || userId === null) return bad('invalid');
  const r = await removeMember({ operatorId, userId, actorUserId: intOrNull(q.get('actorUserId')) });
  if (r.ok) console.log(`[internal/team] miembro quitado (operatorId=${operatorId}, userId=${userId})`);
  return r.ok ? out({ ok: true }) : bad(r.error);
}
