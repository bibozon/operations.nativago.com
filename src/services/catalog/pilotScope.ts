// Qué entra en el piloto (decisión del dueño, 28-dic-2026): mientras la reserva sea gratis no se publican actividades en las
// que el operador gasta dinero ANTES de la salida (buceo con tanque, barco privado, comida o transporte ya pagados): si el
// viajero no llega, no hay de dónde cubrirlo. Se guardan como borrador y se abren en la Fase 2, con pago al reservar.
import { isDiving } from './divingRule';

/** Fase 2: la reserva se cobra. Se enciende con PREPAID_BOOKINGS=on (también en el sitio), sin tocar código. */
export const prepaidBookings = (): boolean => process.env.PREPAID_BOOKINGS === 'on';

/** Se sabe por el título o la categoría, diga lo que diga el operador. */
export const waitsForPrepay = (a: { title: string; categorySlug?: string | null }): boolean => !prepaidBookings() && isDiving(a);
