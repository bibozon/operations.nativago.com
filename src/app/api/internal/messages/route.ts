import { NextRequest, NextResponse } from 'next/server';
import { safeEqual } from '@/lib/secureCompare';
import { listConversations, postMessage, readThread, removeMessage, type ConversationError, type Speaker } from '@/services/conversation/conversation';

// Ruta de SERVICIO A SERVICIO: el servicio `messages` del panel lee y escribe las conversaciones de las reservas. Él ya comprobó la
// sesión y el permiso y dice con qué operador habla (null = equipo NativaGo). Clave propia: CMS_MESSAGES_SERVICE_KEY (≥ 32); sin
// ella, 404.
//   GET  ?operatorId=                → lista (sin operatorId: todas, solo NativaGo)
//   GET  ?operatorId=&code=&userId=  → una conversación
//   POST { operatorId, userId, code, action: 'send' | 'remove', text?, messageId? }
export const runtime = 'nodejs';
const reply = (status: number, body: unknown) => NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } });
const STATUS: Record<ConversationError, number> = { not_found: 404, closed: 409, empty: 400, too_long: 400, rate_limited: 429 };
const CODE_RE = /^[A-Z0-9-]{4,32}$/, ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

function guard(req: NextRequest) {
  const key = process.env.CMS_MESSAGES_SERVICE_KEY ?? '';
  if (key.length < 32) return reply(404, { ok: false, error: 'not_found' });
  return safeEqual(req.headers.get('x-service-key'), key) ? null : reply(401, { ok: false, error: 'unauthorized' });
}
const speaker = (operatorId: string | null, userId: number): Speaker => (operatorId ? { side: 'OPERATOR', operatorId, userId } : { side: 'NATIVAGO', userId });

export async function GET(req: NextRequest) {
  const denied = guard(req);
  if (denied) return denied;
  const q = req.nextUrl.searchParams;
  const operatorId = q.get('operatorId') || null, code = q.get('code');
  if (operatorId && !ID_RE.test(operatorId)) return reply(400, { ok: false, error: 'invalid' });
  if (code === null) return reply(200, { ok: true, conversations: await listConversations(operatorId, !operatorId) });
  const userId = Number(q.get('userId'));
  if (!CODE_RE.test(code) || !Number.isInteger(userId) || userId <= 0) return reply(400, { ok: false, error: 'invalid' });
  const thread = await readThread(code, speaker(operatorId, userId));
  return thread ? reply(200, { ok: true, thread }) : reply(404, { ok: false, error: 'not_found' });
}

export async function POST(req: NextRequest) {
  const denied = guard(req);
  if (denied) return denied;
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const operatorId = typeof b?.operatorId === 'string' && b.operatorId ? b.operatorId : null;
  const code = typeof b?.code === 'string' ? b.code : '';
  const userId = b?.userId;
  // Sin `operatorId` habla NativaGo: tiene que venir en null a propósito, no faltar.
  if (!b || !('operatorId' in b) || (operatorId && !ID_RE.test(operatorId)) || !CODE_RE.test(code) || typeof userId !== 'number' || !Number.isInteger(userId)) return reply(400, { ok: false, error: 'invalid' });
  const who = speaker(operatorId, userId);
  if (b.action === 'remove') {
    const thread = typeof b.messageId === 'string' ? await removeMessage(code, who, b.messageId) : null;
    return thread ? reply(200, { ok: true, thread }) : reply(404, { ok: false, error: 'not_found' });
  }
  if (b.action !== 'send') return reply(400, { ok: false, error: 'invalid' });
  const r = await postMessage(code, who, b.text);
  return r.ok ? reply(200, r) : reply(STATUS[r.error], r);
}
