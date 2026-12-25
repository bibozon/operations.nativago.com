import { NextRequest } from 'next/server';
import { applyVerification, isVerificationAction, listOperatorsForReview } from '@/services/operator/verification';
import { adminGuard, out } from '../guard';

// Operadores para el panel nuevo (J7). GET ?filtro=review|all → lista con estado de revisión y documentos;
// POST { operatorId, action, notes?, actorUserId } → aplica la acción (misma lógica que /admin/operators/verification).
export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const denied = adminGuard(req);
  if (denied) return denied;
  const filter = req.nextUrl.searchParams.get('filtro') === 'all' ? 'all' : 'review';
  return out({ ok: true, operators: await listOperatorsForReview(filter) });
}

export async function POST(req: NextRequest) {
  const denied = adminGuard(req);
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const operatorId = typeof body?.operatorId === 'string' ? body.operatorId : '';
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(operatorId) || !isVerificationAction(body?.action)) return out({ ok: false, error: 'invalid' }, 400);
  const r = await applyVerification({ operatorId, action: body.action, notes: typeof body.notes === 'string' ? body.notes : null });
  if (!r.ok) return out({ ok: false, error: r.error }, r.error === 'not_found' ? 404 : 409);
  console.log(`[internal/admin/operators] ${body.action} (operatorId=${operatorId}, actorUserId=${Number(body.actorUserId) || 'desconocido'}) → ${r.status}`);
  return out(r);
}
