// Estado del contacto previo de una reserva. Sin base de datos: lo usan la reserva pública, el check-in y los correos.

export type PrecheckStatus = 'pending' | 'cleared' | 'needs_doctor';
export interface PrecheckView { status: PrecheckStatus; clearedGuests: number }

/** `null` si la actividad no lo exige. */
export function precheckView(b: { experience: { precheckRequired?: boolean | null }; precheck?: { result: string; clearedGuests: number } | null }): PrecheckView | null {
  if (!b.experience.precheckRequired) return null;
  if (!b.precheck) return { status: 'pending', clearedGuests: 0 };
  return b.precheck.result === 'CLEARED' ? { status: 'cleared', clearedGuests: b.precheck.clearedGuests } : { status: 'needs_doctor', clearedGuests: 0 };
}
