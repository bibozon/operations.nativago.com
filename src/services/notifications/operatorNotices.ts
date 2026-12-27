// Avisos al operador que no dependen de una reserva: estado de su cuenta y de sus actividades. Se envían directo
// (la cola NotificationOutbox está atada a una reserva) y nunca rompen la acción: si el correo falla, se registra y
// se devuelve `false` para que el panel lo diga.
import prisma from '@/lib/db';
import { isEmailConfigured, sendEmail } from '@/lib/mailer';
import { langForCountry, operatorActivityNotice, operatorVerificationNotice, type RenderedMail, type VerificationNotice } from './emailTemplates';

/** Panel del operador: el nuevo (PANEL_PUBLIC_URL) o, sin él, el login del CMS (CMS_PUBLIC_URL). */
export function operatorPanelLink(env: Record<string, string | undefined> = process.env): string | null {
  const panel = (env.PANEL_PUBLIC_URL ?? '').trim().replace(/\/+$/, '');
  if (/^https?:\/\//.test(panel)) return `${panel}/`;
  const cms = (env.CMS_PUBLIC_URL ?? '').trim().replace(/\/+$/, '');
  return /^https?:\/\//.test(cms) ? `${cms}/cms/login` : null;
}

async function send(mail: RenderedMail, tag: string): Promise<boolean> {
  // Sin proveedor configurado sendEmail omite en silencio: eso NO es «enviado».
  if (!isEmailConfigured()) return false;
  try {
    await sendEmail({ from: process.env.EMAIL_FROM ?? 'NativaGo <noreply@nativago.com>', to: mail.to, subject: mail.subject, html: mail.html });
    return true;
  } catch (error) {
    console.error(`[operatorNotices] ${tag} no se envió:`, error instanceof Error ? error.message : error);
    return false;
  }
}

export async function notifyOperatorVerification(operatorId: string, action: VerificationNotice, notes: string | null): Promise<boolean> {
  const op = await prisma.operator.findUnique({ where: { id: operatorId }, select: { name: true, email: true, country: { select: { code: true } } } });
  if (!op?.email) return false;
  return send(operatorVerificationNotice(action, { operatorName: op.name, email: op.email, lang: langForCountry(op.country?.code), panelUrl: operatorPanelLink(), notes }), `verificación ${action}`);
}

export async function notifyActivityStatus(experienceId: string, status: 'PUBLISHED' | 'REJECTED', reason: string | null = null): Promise<boolean> {
  const exp = await prisma.experience.findUnique({ where: { id: experienceId }, select: { title: true, operator: { select: { name: true, email: true, country: { select: { code: true } } } } } });
  if (!exp?.operator?.email) return false;
  return send(operatorActivityNotice(status, { operatorName: exp.operator.name, email: exp.operator.email, lang: langForCountry(exp.operator.country?.code), panelUrl: operatorPanelLink(), title: exp.title, notes: reason }), `actividad ${status}`);
}
