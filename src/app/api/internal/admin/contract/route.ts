import { NextRequest } from 'next/server';
import { buildOperatorContract, pdfResponse } from '@/services/operator/contract';
import { adminGuard, out } from '../guard';

// GET ?operatorId= → PDF del termo de adesão, para soporte y superadmin (el servicio `admin` decide el permiso).
export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const denied = adminGuard(req);
  if (denied) return denied;
  const id = req.nextUrl.searchParams.get('operatorId') ?? '';
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) return out({ ok: false, error: 'invalid' }, 400);
  const r = await buildOperatorContract(id);
  return r.ok ? pdfResponse(r) : out(r, r.error === 'not_found' ? 404 : 409);
}
