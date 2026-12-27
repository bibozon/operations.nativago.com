// Motivos de cancelación: lista cerrada (operacion-cancelaciones-soporte-buceo.md §2). Sin base de datos.
// `Booking.cancelCode` guarda el código (para medir) y `cancelReason` el texto que lee la otra parte.
// REGLA DE DATOS (LGPD): nunca se pide ni se guarda la salud de nadie. Por eso el viajero elige «imprevisto», no «salud», y
// «el viajante no cumple los requisitos» no admite texto.

type Lang = 'pt' | 'es';
export type CancelledBy = 'GUEST' | 'OPERATOR' | 'NATIVAGO' | 'SYSTEM';

interface Reason { pt: string; es: string; /** Texto del operador: obligatorio, opcional o no se acepta. */ detail: 'required' | 'optional' | 'none' }

export const OPERATOR_REASONS = {
  weather: { pt: 'Mau tempo ou mar agitado', es: 'Mal tiempo o mar agitado', detail: 'optional' },
  port_closed: { pt: 'A Marinha não liberou a saída', es: 'La Marina no autorizó la salida', detail: 'optional' },
  authority: { pt: 'Área fechada por uma autoridade', es: 'Área cerrada por una autoridad', detail: 'required' },
  safety: { pt: 'Condição insegura no local', es: 'Condición insegura en el lugar', detail: 'required' },
  traveler_unfit: { pt: 'O viajante não atende aos requisitos da atividade', es: 'El viajero no cumple los requisitos de la actividad', detail: 'none' },
  equipment: { pt: 'Problema com o barco ou equipamento', es: 'Problema con el barco o el equipo', detail: 'optional' },
  staff: { pt: 'Instrutor ou guia indisponível', es: 'Instructor o guía no disponible', detail: 'optional' },
  min_people: { pt: 'Não chegamos ao número mínimo de pessoas', es: 'No llegamos al número mínimo de personas', detail: 'optional' },
  oversold: { pt: 'Os lugares já estavam vendidos', es: 'Los lugares ya estaban vendidos', detail: 'optional' },
  other: { pt: 'Outro motivo', es: 'Otro motivo', detail: 'required' },
} as const satisfies Record<string, Reason>;

export const GUEST_REASONS = {
  plans: { pt: 'Mudança de planos', es: 'Cambio de planes' },
  date: { pt: 'Prefere outra data ou horário', es: 'Prefiere otra fecha u hora' },
  personal: { pt: 'Imprevisto pessoal', es: 'Imprevisto personal' },
  weather_worry: { pt: 'Preocupação com o tempo', es: 'Preocupación por el clima' },
  transport: { pt: 'Problema com transporte ou hospedagem', es: 'Problema con transporte u hospedaje' },
  price: { pt: 'Escolheu outra opção', es: 'Eligió otra opción' },
  mistake: { pt: 'Reserva por engano ou repetida', es: 'Reserva por error o repetida' },
  operator_contact: { pt: 'Não conseguiu falar com o operador', es: 'No pudo hablar con el operador' },
} as const;

export const DETAIL_MIN = 4;
export const DETAIL_MAX = 300;

export type OperatorReason = keyof typeof OPERATOR_REASONS;
const has = <T extends object>(list: T, code: string): code is Extract<keyof T, string> => Object.hasOwn(list, code);

/** Motivo del operador, o null si falta algo. Sin código (panel anterior) es «otro motivo» con su texto. */
export function operatorReason(code: string, detail: string, lang: Lang): { code: OperatorReason; text: string } | null {
  const key = code || 'other';
  if (!has(OPERATOR_REASONS, key)) return null;
  const r: Reason = OPERATOR_REASONS[key];
  const extra = r.detail === 'none' ? '' : detail.replace(/\s+/g, ' ').trim().slice(0, DETAIL_MAX);
  if (r.detail === 'required' && extra.length < DETAIL_MIN) return null;
  if (key === 'other') return { code: key, text: extra };
  return { code: key, text: extra ? `${r[lang]}: ${extra}` : r[lang] };
}

/** Motivo del viajero: opcional (arrepentirse no exige justificación) y sin texto libre. Un código desconocido se ignora. */
export function guestReason(code: unknown, lang: Lang): { code: string; text: string } | null {
  return typeof code === 'string' && has(GUEST_REASONS, code) ? { code, text: GUEST_REASONS[code][lang] } : null;
}

export function cancelledByOf(role: string): CancelledBy {
  if (role === 'CUSTOMER') return 'GUEST';
  if (role === 'SUPERADMIN' || role === 'SUPPORT') return 'NATIVAGO';
  return role === 'SYSTEM' ? 'SYSTEM' : 'OPERATOR';
}
