// Cuántas personas llegaron y cuánto se cobra por ellas. Sin base de datos: la usan el check-in, la comisión y los correos.
// Una reserva con check-in y `guestsArrived` vacío es anterior al check-in por persona: cuentan todas.

export interface PartyBooking {
  guests: number;
  guestsArrived?: number | null;
}

/** Entre 1 y lo reservado: el check-in nunca pasa del grupo reservado. Sin número, todas. */
export function clampArrived(arrived: number | null | undefined, guests: number): number {
  return typeof arrived === 'number' && Number.isInteger(arrived) ? Math.min(Math.max(arrived, 1), Math.max(guests, 1)) : guests;
}

export function arrivedOf(b: PartyBooking): number {
  return clampArrived(b.guestsArrived, b.guests);
}

/** Precio por persona: solo pagan las que llegaron. */
export function amountForArrived(b: PartyBooking & { amount: number }): number {
  return b.guests > 0 ? Math.round(((b.amount * arrivedOf(b)) / b.guests) * 100) / 100 : b.amount;
}
