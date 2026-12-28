// Mensajes viajero ↔ operador: oculta teléfonos, correos, enlaces y usuarios de redes ANTES de guardar, y detecta la propuesta de
// cerrar por fuera. Reglas simples y visibles, sin enviar el texto a terceros. No es infalible: baja la tentación y deja rastro.
export const HIDDEN = { pt: '[contato oculto]', es: '[contacto oculto]' } as const;

const EMAIL = /[\p{L}\d._%+-]+\s*(?:@|\(at\)|\[at\]|\sarroba\s)\s*[\p{L}\d-]+(?:\s*(?:\.|\sponto\s|\spunto\s)\s*[\p{L}\d-]+)+/giu;
const LINK = /(?:https?:\/\/|www\.)\S+|\b[\p{L}\d-]+(?:\.[\p{L}\d-]+)*\.(?:com|br|net|org|me|link|io|app|info|site|online)(?:\/\S*)?(?![\p{L}\d])/giu;
const HANDLE = /(?<![\p{L}\d])@[\p{L}\d._]{3,}/giu;
/** 8 cifras o más, separadas como en un teléfono. Fechas (28/12/2026), horas (10:30) y precios (R$ 1.200,00) no entran. */
const PHONE = /(?<![\d/:$,.])\+?\(?\d(?:[\s().-]{0,3}\d){7,14}(?![\d/:])/g;
const DIGIT_WORD = '(?:zero|cero|uma?|uno|dois|duas|dos|tr[eê]s|quatro|cuatro|cinco|seis|meia|sete|siete|oito|ocho|nove|nueve|one|two|three|four|five|six|seven|eight|nine)';
const SPELLED = new RegExp(`(?<![\\p{L}])${DIGIT_WORD}(?:[\\s,.-]+${DIGIT_WORD}){7,}(?![\\p{L}])`, 'giu');

/** «Pago en el destino» es lo normal aquí, así que hablar de Pix o efectivo no es señal: lo es salir de NativaGo. */
const OUTSIDE = [
  /\bpor fora\b/i, /\bpor fuera\b/i, /\boff[- ]?platform\b/i,
  /\b(?:cancel\p{L}*)\b.{0,60}\b(?:diret\p{L}*|direct\p{L}*|por aqui|comigo|conmigo|desconto|descuento|discount|mais barato|m[aá]s barato|cheaper)/iu,
  /\b(?:sem|sin|without)\s+(?:a\s+|la\s+)?(?:nativago|plataforma|platform|site|p[aá]gina|comiss\p{L}*|comisi\p{L}*)/iu,
  /\b(?:reserv\p{L}*|pag\p{L}*|book|pay)\s+(?:direto|directo|direct\p{L}*)\s+(?:com|con|with)\b/iu,
];

export interface Moderated { text: string; hidContact: boolean; outside: boolean }

export function moderate(raw: string, lang: 'pt' | 'es', opts: { contactOpen: boolean }): Moderated {
  let text = raw;
  let hidContact = false;
  if (!opts.contactOpen) {
    const hide = () => { hidContact = true; return HIDDEN[lang]; };
    for (const re of [EMAIL, LINK, HANDLE, PHONE, SPELLED]) text = text.replace(re, hide);
  }
  return { text, hidContact, outside: OUTSIDE.some((re) => re.test(raw)) };
}
