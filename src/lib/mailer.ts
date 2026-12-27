// Mailer mínimo del CMS — solo Resend (HTTP API), sin dependencia nueva de SMTP.
// Si RESEND_API_KEY no está configurada, el envío se omite silenciosamente
// (logueando una advertencia) en vez de romper el flujo que lo llama (ej. check-in).

import { inlineImages } from './emailLogo';

interface MailOptions {
  to: string;
  subject: string;
  html: string;
}

export function isEmailConfigured(): boolean {
  return (process.env.RESEND_API_KEY ?? '').trim().length > 0;
}

/** Remitente. Sin EMAIL_FROM se usa el de prueba de Resend: nunca un dominio ajeno (nativago.com es de un tercero). */
export const mailFrom = (env: Record<string, string | undefined> = process.env): string => (env.EMAIL_FROM ?? '').trim() || 'NativaGo <onboarding@resend.dev>';

/**
 * EMAIL_TEST_TO: mientras no haya dominio verificado, Resend solo entrega al dueño de su cuenta. En Preview todo llega a
 * ese buzón, con el destinatario real en el asunto. En producción se ignora SIEMPRE, aunque alguien cargue la variable.
 */
export function testRecipient(env: Record<string, string | undefined> = process.env): string | null {
  const to = (env.EMAIL_TEST_TO ?? '').trim();
  return env.VERCEL_ENV !== 'production' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) ? to : null;
}

export async function sendEmail(opts: MailOptions): Promise<void> {
  const resendKey = (process.env.RESEND_API_KEY ?? '').trim();
  if (!resendKey) {
    console.warn('[mailer] RESEND_API_KEY no configurada — correo omitido:', opts.subject, '->', opts.to);
    return;
  }
  const to = testRecipient() ?? opts.to;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${resendKey}`,
    },
    body: JSON.stringify({
      from: mailFrom(),
      to: [to],
      subject: to === opts.to ? opts.subject : `[Teste · para ${opts.to}] ${opts.subject}`,
      html: opts.html,
      ...(inlineImages(opts.html).length ? { attachments: inlineImages(opts.html) } : {}),
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => res.statusText);
    throw new Error(`Resend API error ${res.status}: ${body}`);
  }
}
