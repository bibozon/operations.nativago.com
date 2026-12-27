import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/db';
import { repeatedSamples } from '@/services/catalog/repeated';

// TEMPORAL (dic-2026): oculta las actividades de EJEMPLO repetidas. Quitar del repo en cuanto se aplique.
// Solo existe en Preview (detrás de la protección de Vercel); en Production o en local responde 404. Solo toca
// operadores «[PRUEBA]» y no borra nada: pasa a borrador (DRAFT), reversible.
//   GET → plan (cuenta, no cambia nada)   ·   POST { "confirmar": "ocultar-repetidas" } → aplica
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const out = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } });
const inPreview = () => process.env.VERCEL_ENV === 'preview';

async function plan() {
  const rows = await prisma.experience.findMany({
    where: { status: 'PUBLISHED', operator: { name: { startsWith: '[PRUEBA]' } } },
    select: { id: true, title: true, cityId: true, operatorId: true, createdAt: true },
  });
  return { total: rows.length, hide: repeatedSamples(rows) };
}

export async function GET() {
  if (!inPreview()) return out({ ok: false, error: 'not_found' }, 404);
  const { total, hide } = await plan();
  return out({ ok: true, publicadas: total, repetidas: hide.length, quedan: total - hide.length });
}

export async function POST(req: NextRequest) {
  if (!inPreview()) return out({ ok: false, error: 'not_found' }, 404);
  const body = (await req.json().catch(() => null)) as { confirmar?: unknown } | null;
  if (body?.confirmar !== 'ocultar-repetidas') return out({ ok: false, error: 'invalid' }, 400);
  const { total, hide } = await plan();
  const r = await prisma.experience.updateMany({ where: { id: { in: hide }, status: 'PUBLISHED' }, data: { status: 'DRAFT' } });
  console.log(`[sample-dedupe] ocultas ${r.count} de ${total}`);
  return out({ ok: true, ocultas: r.count, quedan: total - r.count });
}
