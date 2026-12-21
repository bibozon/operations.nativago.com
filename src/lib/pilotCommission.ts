// Comisión del piloto (fase 1), según el modelo de negocio:
// - 10 % por cada reserva con CHECK-IN confirmado (`checkedInAt`). Nunca por reservas que no se presentaron.
// - `status = CONFIRMED` NO sirve: también se marca a mano desde el panel y no prueba que el cliente vino.
// - La meta colectiva de 100 (gatillo de fase 2) es la suma de reservas con check-in de TODOS los pioneros.
// Función pura: la usa la pantalla /admin/commissions y se prueba sin base de datos.

export const PILOT_COMMISSION_RATE = 0.1;
export const PILOT_GOAL_BOOKINGS = 100;

export interface CommissionBooking {
  amount: number;
  status: string;
  checkedInAt: Date | null;
}

/** ¿Esta reserva cuenta para la comisión y para la meta? Solo con check-in y no cancelada. */
export function countsForCommission(b: CommissionBooking): boolean {
  return b.checkedInAt !== null && b.status !== 'CANCELLED';
}

export function commissionFor(bookings: CommissionBooking[], rate = PILOT_COMMISSION_RATE) {
  const counted = bookings.filter(countsForCommission);
  const totalAmount = counted.reduce((sum, b) => sum + b.amount, 0);
  return { checkedInCount: counted.length, totalAmount, commissionOwed: Math.round(totalAmount * rate * 100) / 100 };
}

export function goalProgress(totalCheckedIn: number, goal = PILOT_GOAL_BOOKINGS) {
  return { totalCheckedIn, goal, pct: Math.min(100, Math.round((totalCheckedIn / goal) * 100)), reached: totalCheckedIn >= goal };
}
