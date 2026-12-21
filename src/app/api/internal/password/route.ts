import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import prisma from '@/lib/db';
import { safeEqual } from '@/lib/secureCompare';

// Ruta de SERVICIO A SERVICIO: la llama el servicio `auth` del panel nuevo (nativago-paneles) cuando una persona
// usa un enlace válido de «redefinir senha». El CMS sigue siendo el ÚNICO que escribe en `User` y el que decide cómo
// se guarda la contraseña (bcrypt, costo 12, igual que el registro).
// Autenticación: `x-service-key` = CMS_AUTH_SERVICE_KEY (≥ 32), en tiempo constante. Sin la variable la ruta no
// existe (404). Distinta de CMS_SERVICE_KEY (check-in): quien hace check-ins no puede cambiar contraseñas.
//
// Un solo uso, sin tabla de tokens: solo cambia la contraseña si la actual sigue siendo `expectedHash` (la que el
// enlace tenía atada). Es un UPDATE condicional atómico: dos envíos a la vez del mismo enlace → solo uno gana (409).

export const runtime = 'nodejs';

const MIN_KEY_LENGTH = 32;
const MIN_PASSWORD = 10;
const MAX_PASSWORD = 200;

function configuredKey(): string | null {
  const key = process.env.CMS_AUTH_SERVICE_KEY ?? '';
  return key.length >= MIN_KEY_LENGTH ? key : null;
}

export async function POST(req: NextRequest) {
  const expected = configuredKey();
  if (!expected) return NextResponse.json({ ok: false }, { status: 404 });
  if (!safeEqual(req.headers.get('x-service-key'), expected)) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const userId = Number.isInteger(body?.userId) ? (body.userId as number) : null;
  const expectedHash = typeof body?.expectedHash === 'string' ? body.expectedHash : '';
  const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';
  if (userId === null || !expectedHash.startsWith('$2') || newPassword.length < MIN_PASSWORD || newPassword.length > MAX_PASSWORD) {
    return NextResponse.json({ ok: false, error: 'invalid' }, { status: 400 });
  }

  const hash = await bcrypt.hash(newPassword, 12);
  const { count } = await prisma.user.updateMany({ where: { id: userId, password: expectedHash }, data: { password: hash } });
  if (count === 0) {
    // La contraseña ya cambió (enlace usado o viejo) o la cuenta no existe: misma respuesta.
    return NextResponse.json({ ok: false, error: 'stale' }, { status: 409 });
  }
  console.log(`[internal/password] contraseña cambiada (userId=${userId})`);
  return NextResponse.json({ ok: true });
}
