import { NextRequest } from 'next/server';
import { addPhoto, setPhotos } from '@/services/catalog/operatorActivities';
import { activitiesGuard, actorFrom, fail, ID_RE, out } from '../guard';

//   POST multipart: operatorId, activityId, kind (gallery|meeting), actorUserId, actorEmail, actorRole, file
//                                                       → sube (tipo por los bytes, ≤ 5 MB) y la agrega
//   PUT  { operatorId, activityId, actor, images }      → reordena o quita (solo fotos que ya son de la actividad)
export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  const denied = activitiesGuard(req);
  if (denied) return denied;
  const form = await req.formData().catch(() => null);
  const operatorId = String(form?.get('operatorId') ?? '');
  const activityId = String(form?.get('activityId') ?? '');
  const kind = form?.get('kind') === 'meeting' ? 'meeting' : 'gallery';
  const file = form?.get('file');
  if (!ID_RE.test(operatorId) || !ID_RE.test(activityId) || !(file instanceof Blob)) return fail({ error: 'invalid' });
  const userId = Number(form?.get('actorUserId'));
  const actor = actorFrom({ userId: Number.isInteger(userId) ? userId : undefined, email: form?.get('actorEmail') ?? undefined, role: form?.get('actorRole') ?? undefined });
  const r = await addPhoto(operatorId, activityId, file, kind, actor);
  return r.ok ? out(r, 201) : fail(r);
}

export async function PUT(req: NextRequest) {
  const denied = activitiesGuard(req);
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const operatorId = typeof body?.operatorId === 'string' ? body.operatorId : '';
  const activityId = typeof body?.activityId === 'string' ? body.activityId : '';
  if (!ID_RE.test(operatorId) || !ID_RE.test(activityId)) return fail({ error: 'invalid' });
  const r = await setPhotos(operatorId, activityId, body?.images, actorFrom(body?.actor));
  return r.ok ? out(r) : fail(r);
}
