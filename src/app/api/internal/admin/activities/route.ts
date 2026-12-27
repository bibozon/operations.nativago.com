import { NextRequest } from 'next/server';
import { decideActivity, isReviewAction, listActivitiesForReview } from '@/services/catalog/activityReview';
import { adminGuard, out } from '../guard';

// Revisión de actividades para el panel nuevo (P25). GET ?filtro=pending|all → lista;
// POST { activityId, action: publish|reject|unpublish, notes?, actorUserId, actorRole } → decide y avisa al operador.
export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const denied = adminGuard(req);
  if (denied) return denied;
  return out({ ok: true, activities: await listActivitiesForReview(req.nextUrl.searchParams.get('filtro') === 'all' ? 'all' : 'pending') });
}

export async function POST(req: NextRequest) {
  const denied = adminGuard(req);
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const activityId = typeof body?.activityId === 'string' ? body.activityId : '';
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(activityId) || !isReviewAction(body?.action)) return out({ ok: false, error: 'invalid' }, 400);
  const role = body.actorRole === 'support' || body.actorRole === 'superadmin' ? body.actorRole : 'desconocido';
  const r = await decideActivity({
    activityId, action: body.action, notes: typeof body.notes === 'string' ? body.notes : null,
    actor: { userId: Number(body.actorUserId) || null, role: `panel:${role}` },
  });
  if (r.ok) return out(r);
  return out(r, r.error === 'not_found' ? 404 : r.error === 'notes_required' ? 400 : 409);
}
