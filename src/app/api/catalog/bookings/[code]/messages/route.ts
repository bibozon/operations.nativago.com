import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimit } from '@/lib/rateLimit';
import { postMessage, readThread, removeMessage, type ConversationError } from '@/services/conversation/conversation';

// Conversación del viajero con el operador. Código + correo son la prueba de que la reserva es suya (como en la reserva).
// Todo por POST: el correo y el texto nunca van en la dirección.
//   POST { email, action: 'read' | 'send' | 'remove', text?, messageId? }
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STATUS: Record<ConversationError, number> = { not_found: 404, closed: 409, empty: 400, too_long: 400, rate_limited: 429 };
const reply = (status: number, body: unknown) => NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } });

export async function POST(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const email = typeof b?.email === 'string' ? b.email.toLowerCase().trim() : '';
  if (!EMAIL_RE.test(email)) return reply(400, { ok: false, error: 'invalid' });
  const who = { side: 'GUEST' as const, email };
  if (b!.action === 'read' || b!.action === 'remove') {
    const thread = b!.action === 'read' ? await readThread(code, who) : typeof b!.messageId === 'string' ? await removeMessage(code, who, b!.messageId) : null;
    return thread ? reply(200, { ok: true, thread }) : reply(404, { ok: false, error: 'not_found' });
  }
  if (b!.action !== 'send') return reply(400, { ok: false, error: 'invalid' });
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0] ?? 'unknown';
  if (!checkRateLimit(`message:${ip}`, 40).ok) return reply(429, { ok: false, error: 'rate_limited' });
  const r = await postMessage(code, who, b!.text);
  return r.ok ? reply(200, r) : reply(STATUS[r.error], r);
}
