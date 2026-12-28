// Cuándo se muestran los teléfonos (viajero ↔ operador). Decisión del dueño, 28-dic-2026: hablar antes por fuera facilita acordar
// otro pago y cancelar aquí. Antes de la salida se habla por los mensajes de NativaGo; el teléfono aparece para encontrarse.
import { CHECKIN_EARLY_MS } from '@/services/booking/window';

/** Hasta 2 h después de la hora real: alguien perdido en el muelle, o el barco que al final no sale. */
export const CONTACT_LATE_MS = 2 * 60 * 60 * 1000;

/** Solo reservas confirmadas, desde que abre el check-in. Al cancelar, deja de mostrarse. */
export function contactOpen(b: { status: string; date: Date; delayedTo?: Date | null }, now = Date.now()): boolean {
  return b.status === 'CONFIRMED' && now >= new Date(b.date).getTime() - CHECKIN_EARLY_MS && now <= new Date(b.delayedTo ?? b.date).getTime() + CONTACT_LATE_MS;
}
