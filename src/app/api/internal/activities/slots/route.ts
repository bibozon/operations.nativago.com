import { NextRequest } from 'next/server';
import { addSlot, listSlots, removeSlot } from '@/services/catalog/operatorActivities';
import { activitiesGuard, fail, ID_RE, out } from '../guard';

//   GET    ?operatorId=&activityId=&days=               → horarios y personas reservadas por día (zona del país)
//   POST   { operatorId, activityId, date, time, capacity } → agrega un horario (hora local, 1..50 lugares)
//   DELETE ?operatorId=&activityId=&slotId=            → quita (409 si el cupo que queda no alcanza para lo reservado)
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
  const r = await removeSlot(operatorId, activityId, q.get('slotId') ?? '');
  return r.ok ? out(r) : fail(r);
}
