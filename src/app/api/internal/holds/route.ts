import { NextRequest, NextResponse } from 'next/server';
import { safeEqual } from '@/lib/secureCompare';
import { capacityHoldsEnabled } from '@/services/booking/capacity';
import { createManualHold, deleteManualHold, HOLD_LIMITS, listHolds, parseHoldInput } from '@/services/availability/holds';

// Ruta de SERVICIO A SERVICIO para los bloqueos de cupo (paso 2 del calendario). La llama el servicio
// `availability-holds` del panel nuevo con el operatorId de la sesión del gerente; el CMS verifica que la actividad
// sea de ese operador y sigue siendo el único que escribe.
// Autenticación: `x-service-key` = CMS_HOLDS_SERVICE_KEY (≥ 32), en tiempo constante; sin la variable la ruta no
// existe (404). Clave propia (mínimo privilegio). También 404 mientras CMS_CAPACITY_HOLDS no sea «on» (ver capacity.ts).
//   GET    ?operatorId=&from=&to=          → bloqueos que se cruzan con el rango (máx. 400 días)
//   POST   { operatorId, createdById?, experienceId, startsAt, endsAt?, spots, note? } → crea (MANUAL)
//   DELETE ?operatorId=&id=                → borra (solo MANUAL)

export const runtime = 'nodejs';
const MIN_KEY_LENGTH = 32;
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

function authorized(req: NextRequest): 'ok' | 'missing' | 'denied' {
  const key = process.env.CMS_HOLDS_SERVICE_KEY ?? '';
  // Sin la tabla (CMS_CAPACITY_HOLDS distinto de «on») la ruta no existe, aunque haya clave.
  if (key.length < MIN_KEY_LENGTH || !capacityHoldsEnabled()) return 'missing';
  return safeEqual(req.headers.get('x-service-key'), key) ? 'ok' : 'denied';
}
const bad = (status: number, error: string) => NextResponse.json({ ok: false, error }, { status, headers: { 'cache-control': 'no-store' } });
const good = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } });

function guard(req: NextRequest): NextResponse | null {
  const a = authorized(req);
  return a === 'ok' ? null : bad(a === 'missing' ? 404 : 401, a === 'missing' ? 'not_found' : 'unauthorized');
}

export async function GET(req: NextRequest) {
  const denied = guard(req);
  if (denied) return denied;
  const q = req.nextUrl.searchParams;
  const operatorId = q.get('operatorId') ?? '';
  const from = new Date(q.get('from') ?? '');
  const to = new Date(q.get('to') ?? '');
  if (!ID_RE.test(operatorId) || Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from
    || to.getTime() - from.getTime() > HOLD_LIMITS.listMaxDays * 86_400_000) return bad(400, 'invalid');
  return good({ ok: true, holds: await listHolds({ operatorId, from, to }) });
}

export async function POST(req: NextRequest) {
  const denied = guard(req);
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const operatorId = typeof body?.operatorId === 'string' ? body.operatorId : '';
  if (!body || !ID_RE.test(operatorId)) return bad(400, 'invalid');
  const parsed = parseHoldInput(body);
  if (!parsed.ok) return bad(400, 'invalid');
  const createdById = Number.isInteger(body.createdById) ? (body.createdById as number) : null;
  const r = await createManualHold({ operatorId, input: parsed.input, createdById, nowMs: Date.now() });
  if (!r.ok) return bad(r.error === 'not_found' ? 404 : 400, r.error);
  const { capacity, booked, held, remaining } = r.day;
  // overbooked: con este bloqueo el día queda por encima del cupo (ya hay reservas de NativaGo que no caben).
  return good({ ok: true, hold: r.hold, day: { capacity, booked, held, remaining, overbooked: capacity > 0 && booked + held > capacity } }, 201);
}

export async function DELETE(req: NextRequest) {
  const denied = guard(req);
  if (denied) return denied;
  const operatorId = req.nextUrl.searchParams.get('operatorId') ?? '';
  const id = req.nextUrl.searchParams.get('id') ?? '';
  if (!ID_RE.test(operatorId) || !ID_RE.test(id)) return bad(400, 'invalid');
  return (await deleteManualHold({ operatorId, id })) ? good({ ok: true }) : bad(404, 'not_found');
}
