import { NextRequest } from 'next/server';
import { addSlot, listSlots, removeSlot, removeSlotsFrom } from '@/services/catalog/operatorActivities';
import { activitiesGuard, fail, ID_RE, out } from '../guard';

//   GET    ?operatorId=&activityId=&days=               → horarios y personas reservadas por día (zona del país)
//   POST   { operatorId, activityId, date, time, capacity } → agrega un horario (hora local, 1..50 lugares);
//          con { until, weekdays: [0..6] } repite la misma hora (hasta 184 días) y responde added y skipped
//   DELETE ?operatorId=&activityId=&slotId=            → quita (409 si el cupo que queda no alcanza para lo reservado);
//          con &following=1 quita también las siguientes a esa hora que no tengan reservas (responde removed y kept)
export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const denied = activitiesGuard(req);
  if (denied) return denied;
  const q = req.nextUrl.searchParams;
  const operatorId = q.get('operatorId') ?? '';
  const activityId = q.get('activityId') ?? '';
  if (!ID_RE.test(operatorId) || !ID_RE.test(activityId)) return fail({ error: 'invalid' });
  const days = Number(q.get('days') ?? 60);
  const r = await listSlots(operatorId, activityId, new Date(), Number.isInteger(days) ? days : 60);
  return r.ok ? out(r) : fail(r);
}

export async function POST(req: NextRequest) {
  const denied = activitiesGuard(req);
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const operatorId = typeof body?.operatorId === 'string' ? body.operatorId : '';
  const activityId = typeof body?.activityId === 'string' ? body.activityId : '';
  if (!body || !ID_RE.test(operatorId) || !ID_RE.test(activityId)) return fail({ error: 'invalid' });
  const r = await addSlot(operatorId, activityId, body, new Date());
  return r.ok ? out(r, 201) : fail(r);
}

export async function DELETE(req: NextRequest) {
  const denied = activitiesGuard(req);
  if (denied) return denied;
  const q = req.nextUrl.searchParams;
  const operatorId = q.get('operatorId') ?? '';
  const activityId = q.get('activityId') ?? '';
  if (!ID_RE.test(operatorId) || !ID_RE.test(activityId)) return fail({ error: 'invalid' });
  const remove = q.get('following') === '1' ? removeSlotsFrom : removeSlot;
  const r = await remove(operatorId, activityId, q.get('slotId') ?? '');
  return r.ok ? out(r) : fail(r);
}
