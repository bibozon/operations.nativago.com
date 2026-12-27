// Primer acceso del dueño: OWNER_EMAIL (variable del entorno) es la única dirección que puede crear un superadmin.
//  - Se crea cuando esa dirección pide «redefinir senha», con una contraseña ALEATORIA que nadie conoce. Quien controla
//    el buzón recibe el enlace y pone la suya: aquí no viaja ni se muestra ninguna contraseña.
//  - Si la dirección ya tenía otra cuenta (p. ej. un operador de prueba), pasa a superadmin con la contraseña anterior
//    ANULADA: quien la hubiera registrado antes no gana nada; solo entra quien abre el enlace en ese buzón.
//  - En ambos casos se retiran los superadmin con correo @nativago.com: ese dominio es de un TERCERO, que recibiría los
//    códigos y enlaces de acceso. No se borran (hay historial que los nombra): quedan sin correo ni contraseña útiles.
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import prisma from '@/lib/db';

/** Dominios que el proyecto usó en pruebas y NO son suyos. */
const FOREIGN_DOMAINS = ['nativago.com'];
const unusable = () => bcrypt.hash(randomBytes(32).toString('base64url'), 12);

export function ownerEmail(env: Record<string, string | undefined> = process.env): string | null {
  const email = (env.OWNER_EMAIL ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || FOREIGN_DOMAINS.includes(email.split('@')[1])) return null;
  return email;
}

/** ¿Hay cuenta de dueño para este correo? La crea si falta. false = no es el dueño (o no está configurado). */
export async function ensureOwner(requested: unknown): Promise<boolean> {
  const email = ownerEmail();
  if (!email || typeof requested !== 'string' || requested.trim().toLowerCase() !== email) return false;
  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true, role: true } });
  if (existing?.role === 'SUPERADMIN') return true;
  if (existing) {
    await prisma.user.update({ where: { id: existing.id }, data: { role: 'SUPERADMIN', password: await unusable() } });
  } else {
    try {
      await prisma.user.create({ data: { email, name: 'Dono da NativaGo', role: 'SUPERADMIN', password: await unusable() } });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') return true; // dos pedidos a la vez
      throw e;
    }
  }
  const others = await prisma.user.findMany({ where: { role: { in: ['SUPERADMIN'] } }, select: { id: true, email: true } });
  for (const u of others.filter((x) => FOREIGN_DOMAINS.includes(x.email.split('@')[1]))) {
    await prisma.user.update({ where: { id: u.id }, data: { email: `desativado-${u.id}@nativago.invalid`, password: await unusable() } });
  }
  console.log(`[owner] cuenta de dueño ${existing ? 'ascendida' : 'creada'}; superadmin retirados: ${others.filter((x) => FOREIGN_DOMAINS.includes(x.email.split('@')[1])).length}`);
  return true;
}
