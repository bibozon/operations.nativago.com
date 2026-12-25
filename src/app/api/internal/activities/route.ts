import { NextRequest } from 'next/server';
import { createActivity, listActivities, updateActivity } from '@/services/catalog/operatorActivities';
import { activitiesGuard, actorFrom, fail, ID_RE, out } from './guard';

//   GET   ?operatorId=                                   → operador, moneda, zona, actividades, ciudades, categorías
//   POST  { operatorId, actor, activity }                → crea (PENDING; solo operador aprobado)
//   PATCH { operatorId, activityId, actor, changes }     → edita (una rechazada vuelve a revisión)
export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const denied = activitiesGuard(req);
  if (denied) return denied;
  const operatorId = req.nextUrl.searchParams.get('operatorId') ?? '';
  if (!ID_RE.test(operatorId)) return fail({ error: 'invalid' });
  const data = await listActivities(operatorId);
  return data ? out({ ok: true, ...data }) : fail({ error: 'not_found' });
}

export async function POST(req: NextRequest) {
  const denied = activitiesGuard(req);
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const operatorId = typeof body?.operatorId === 'string' ? body.operatorId : '';
  if (!ID_RE.test(operatorId) || typeof body?.activity !== 'object' || !body.activity) return fail({ error: 'invalid' });
  const r = await createActivity(operatorId, body.activity as Record<string, unknown>, actorFrom(body.actor));
  if (!r.ok) return fail(r);
  console.log(`[internal/activities] actividad creada (operatorId=${operatorId}, id=${r.activity.id})`);
  return out(r, 201);
}

export async function PATCH(req: NextRequest) {
  const denied = activitiesGuard(req);
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const operatorId = typeof body?.operatorId === 'string' ? body.operatorId : '';
  const activityId = typeof body?.activityId === 'string' ? body.activityId : '';
  if (!ID_RE.test(operatorId) || !ID_RE.test(activityId) || typeof body?.changes !== 'object' || !body.changes) return fail({ error: 'invalid' });
  const r = await updateActivity(operatorId, activityId, body.changes as Record<string, unknown>, actorFrom(body.actor));
  return r.ok ? out(r) : fail(r);
}
