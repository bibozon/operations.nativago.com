import { NextRequest, NextResponse } from 'next/server';
import { safeEqual } from '@/lib/secureCompare';
import { buildOperatorContract, pdfResponse } from '@/services/operator/contract';

// GET ?operatorId= → PDF del termo de adesão, para el gerente de ese operador (el servicio `team` manda el operador de
// la sesión, nunca uno elegido por el navegador). Misma clave que /api/internal/team.
export const runtime = 'nodejs';
const out = (error: string, status: number) => NextResponse.json({ ok: false, error }, { status, headers: { 'cache-control': 'no-store' } });

export async function GET(req: NextRequest) {
  const key = process.env.CMS_TEAM_SERVICE_KEY ?? '';
  if (key.length < 32) return out('not_found', 404);
  if (!safeEqual(req.headers.get('x-service-key'), key)) return out('unauthorized', 401);
  const id = req.nextUrl.searchParams.get('operatorId') ?? '';
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) return out('invalid', 400);
  const r = await buildOperatorContract(id);
  return r.ok ? pdfResponse(r) : out(r.error, r.error === 'not_found' ? 404 : 409);
}
