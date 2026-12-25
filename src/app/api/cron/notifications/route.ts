import { NextRequest, NextResponse } from 'next/server';
import { processOutbox } from '@/services/notifications/outbox';
import { scheduleReminders } from '@/services/notifications/reminders';
import { safeEqual } from '@/lib/secureCompare';

// Lo invoca Vercel Cron (ver vercel.json). Vercel envía
// "Authorization: Bearer <CRON_SECRET>" cuando la variable CRON_SECRET existe.
// Sin secreto configurado o con uno incorrecto, responde 401: nunca es público.
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const secret = (process.env.CRON_SECRET ?? '').trim();
  const provided = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
  if (!safeEqual(provided, secret)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // Primero pone en la cola los recordatorios de las próximas 24 h; luego envía lo vencido. Si programar falla,
  // los avisos ya en cola salen igual.
  const reminders = await scheduleReminders().catch((error) => {
    console.error('[cron] scheduleReminders falló:', error);
    return { scheduled: 0 };
  });
  const result = await processOutbox({ limit: 50 });
  return NextResponse.json({ ok: true, remindersScheduled: reminders.scheduled, ...result });
}
