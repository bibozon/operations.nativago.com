// Estado del contacto previo de una reserva. Sin base de datos: lo usan la reserva pública, el check-in y los correos.

/**
 * `declared`: el viajero declaró que cumple los requisitos (lo normal; nadie tiene que llamarlo). `pending`: marcó que tiene una
 * duda, o es una reserva anterior a la declaración: el operador responde por los mensajes. Las otras dos las anota el operador.
 */
export type PrecheckStatus = 'declared' | 'pending' | 'cleared' | 'needs_doctor';
export interface PrecheckView { status: PrecheckStatus; clearedGuests: number }

/** `null` si la actividad no lo exige. */
export function precheckView(b: { experience: { precheckRequired?: boolean | null }; precheck?: { result: string; clearedGuests: number } | null }): PrecheckView | null {
  if (!b.experience.precheckRequired) return null;
  if (!b.precheck || b.precheck.result === 'QUESTION') return { status: 'pending', clearedGuests: 0 };
  if (b.precheck.result === 'DECLARED') return { status: 'declared', clearedGuests: b.precheck.clearedGuests };
  return b.precheck.result === 'CLEARED' ? { status: 'cleared', clearedGuests: b.precheck.clearedGuests } : { status: 'needs_doctor', clearedGuests: 0 };
}
