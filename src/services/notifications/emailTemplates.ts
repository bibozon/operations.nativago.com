// Plantillas de los avisos de reserva que envía la cola (outbox). Se renderizan
// al momento de enviar, con los datos actuales de la reserva. Idioma: portugués
// si el país de la experiencia es Brasil (piloto), español en cualquier otro caso.
// TODO: guardar el idioma del viajero en la reserva cuando el Marketplace lo envíe.

import type { PrecheckView } from '@/lib/precheck';
import { CHECKIN_LATE_MS } from '@/services/booking/window';
import { LOGO_CID, LOGO_SIZE } from '@/lib/emailLogo';

export type Lang = 'es' | 'pt';

export interface BookingMailData {
  bookingCode: string;
  experienceTitle: string;
  guestName: string;
  guestEmail: string;
  guests: number;
  date: Date;
  timeZone: string;
  operatorName: string;
  operatorEmail: string;
  meetingPoint: string | null;
  reason: string | null;
  voucherUrl: string;
  /** Enlace para valorar la experiencia (sitio público con token, o Marketplace). */
  reviewUrl: string;
  panelUrl: string;
  lang: Lang;
  /** ¿La reserva ya está confirmada? Cambia lo que se le pide al operador. */
  confirmed?: boolean;
  /** Hora real del check-in (aviso CHECKED_IN). */
  checkedInAt?: Date | null;
  /** Personas que llegaron y lo que se cobra por ellas (comprobante del check-in). */
  arrived?: number;
  amountDue?: number;
  currency?: string | null;
  /** Cuándo se canceló: con menos de 24 h el aviso al operador dice «de última hora». */
  cancelledAt?: Date | null;
  /** Contacto previo (buceo): null si la actividad no lo exige. */
  precheck?: PrecheckView | null;
  /** Hora reservada, solo si la salida se atrasó (`date` lleva la nueva). */
  originalDate?: Date | null;
  /** Conversación de la reserva en el panel (operador). */
  messagesUrl?: string;
  /** Teléfonos: solo desde 2 h antes de la salida (lib/contactWindow.ts); antes llegan vacíos. */
  guestPhone?: string | null;
  operatorPhone?: string | null;
}

export function langForCountry(countryCode: string | null | undefined): Lang {
  return (countryCode ?? '').toUpperCase() === 'BR' ? 'pt' : 'es';
}

export function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function dateLabel(d: BookingMailData): string {
  return d.date.toLocaleString(d.lang === 'pt' ? 'pt-BR' : 'es-CO', {
    dateStyle: 'full',
    timeStyle: 'short',
    timeZone: d.timeZone,
  });
}

/** El check-in cierra 15 min después de la hora (services/booking/checkin.ts). Va en la confirmación y en el recordatorio. */
function arrival(d: BookingMailData): string {
  const at = (ms: number) => new Date(d.date.getTime() + ms).toLocaleTimeString(d.lang === 'pt' ? 'pt-BR' : 'es-CO', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: d.timeZone });
  const [arrive, close] = [at(-30 * 60_000), at(CHECKIN_LATE_MS)];
  return d.lang === 'pt'
    ? `<p style="margin:0 0 16px"><strong>Chegue às ${arrive}.</strong> O check-in fecha às ${close}; depois disso o QR não funciona.</p>`
    : `<p style="margin:0 0 16px"><strong>Llega a las ${arrive}.</strong> El check-in cierra a las ${close}; después el QR no funciona.</p>`;
}

/** Marco de todos los avisos: logo oficial, franja de color según el tipo, título y pie. Mismo diseño que los del panel. */
function layout(banner: string, bannerColor: string, bodyHtml: string, footer: string): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"></head>
<body style="margin:0;padding:0;background:#fdfaf4">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fdfaf4"><tr><td align="center" style="padding:28px 14px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #e8dfcf;border-radius:18px;font-family:Inter,'Segoe UI',Arial,sans-serif;color:#17292c">
<tr><td align="center" style="padding:26px 28px 20px"><img src="cid:${LOGO_CID}" width="${LOGO_SIZE.width}" height="${LOGO_SIZE.height}" alt="NativaGo" style="display:block;border:0;font-size:24px;font-weight:800;color:#0b7f8c"></td></tr>
<tr><td style="height:4px;line-height:4px;font-size:0;background:${bannerColor}">&nbsp;</td></tr>
<tr><td style="padding:28px 28px 8px"><h1 style="margin:0;font-size:22px;line-height:1.3;color:#17292c">${esc(banner)}</h1></td></tr>
<tr><td style="padding:0 28px 28px;font-size:16px;line-height:1.6">${bodyHtml}</td></tr>
<tr><td align="center" style="padding:16px 28px;border-top:1px solid #e8dfcf;font-size:13px;line-height:1.5;color:#5b564d">${esc(footer)}</td></tr>
</table></td></tr></table></body></html>`;
}

function detailsBlock(d: BookingMailData, labels: { exp: string; date: string; people: string; code: string }): string {
  return `<div style="background:#F8FAFC;border-radius:10px;padding:14px 16px;margin:16px 0">
    <p style="margin:0 0 4px"><strong>${esc(labels.exp)}:</strong> ${esc(d.experienceTitle)}</p>
    <p style="margin:0 0 4px"><strong>${esc(labels.date)}:</strong> ${esc(dateLabel(d))}</p>
    <p style="margin:0 0 4px"><strong>${esc(labels.people)}:</strong> ${d.guests}</p>
    <p style="margin:0"><strong>${esc(labels.code)}:</strong> ${esc(d.bookingCode)}</p>
  </div>`;
}

function button(href: string, text: string): string {
  return `<div style="text-align:center;margin:24px 0 8px"><a href="${esc(href)}" style="display:inline-block;background:#f7931e;color:#17292c;font-weight:700;padding:14px 28px;border-radius:12px;text-decoration:none">${esc(text)}</a></div>`;
}

export interface RenderedMail {
  to: string;
  subject: string;
  html: string;
}

// Reserva recibida (aún pendiente de confirmación) — al viajero.
export function guestBookingReceived(d: BookingMailData): RenderedMail {
  const pt = d.lang === 'pt';
  const labels = pt
    ? { exp: 'Experiência', date: 'Data', people: 'Pessoas', code: 'Código' }
    : { exp: 'Experiencia', date: 'Fecha', people: 'Personas', code: 'Código' };
  const body = pt
    ? `<p>Olá <strong>${esc(d.guestName)}</strong>,</p>
       <p>Recebemos o seu pedido de reserva. O operador vai confirmá-la em breve e você receberá outro e-mail. O pagamento é feito diretamente ao operador no dia da atividade.</p>
       ${detailsBlock(d, labels)}${button(d.voucherUrl, 'Ver minha reserva e QR de check-in')}`
    : `<p>Hola <strong>${esc(d.guestName)}</strong>,</p>
       <p>Recibimos tu solicitud de reserva. El operador la confirmará pronto y recibirás otro correo. El pago se hace directamente al operador el día de la actividad.</p>
       ${detailsBlock(d, labels)}${button(d.voucherUrl, 'Ver mi reserva y QR de check-in')}`;
  return {
    to: d.guestEmail,
    subject: pt ? `Pedido de reserva recebido — ${d.experienceTitle}` : `Solicitud de reserva recibida — ${d.experienceTitle}`,
    html: layout(pt ? 'Pedido de reserva recebido' : 'Solicitud de reserva recibida', '#0EAEBC', body, '© 2026 NativaGo'),
  };
}

// Reserva nueva — al operador.
export function operatorNewBooking(d: BookingMailData): RenderedMail {
  const pt = d.lang === 'pt';
  const labels = pt
    ? { exp: 'Experiência', date: 'Data', people: 'Pessoas', code: 'Código' }
    : { exp: 'Experiencia', date: 'Fecha', people: 'Personas', code: 'Código' };
  // Con horarios publicados ya está confirmada: solo se pide actuar si no puede atender. Sin horarios, hay que responder.
  const ask = pt
    ? (d.confirmed ? 'Ela já está confirmada e os lugares saíram da venda. Se você não puder atender, cancele no painel e escreva o motivo: o viajante é avisado na hora.' : 'O viajante está esperando a sua resposta: confirme ou cancele no painel.')
    : (d.confirmed ? 'Ya está confirmada y los lugares salieron de la venta. Si no puedes atenderla, cancélala en el panel y escribe el motivo: el viajero recibe el aviso al momento.' : 'El viajero espera tu respuesta: confírmala o cancélala en el panel.');
  const talk = d.precheck?.status === 'pending'
    ? amberBox(pt ? 'O viajante tem uma dúvida sobre os requisitos' : 'El viajero tiene una duda sobre los requisitos', `${pt ? 'Responda pelas mensagens e marque o resultado no painel.' : 'Responde por los mensajes y marca el resultado en el panel.'} <a href="${esc(d.messagesUrl ?? d.panelUrl)}">${pt ? 'Abrir as mensagens' : 'Abrir los mensajes'}</a>.`)
    : d.precheck ? amberBox(pt ? 'Requisitos' : 'Requisitos', pt ? 'O viajante leu e declarou que cumpre. Aplique o formulário de saúde do seu centro antes de começar.' : 'El viajero los leyó y declaró que los cumple. Aplica el formulario de salud de tu centro antes de empezar.') : '';
  const body = pt
    ? `<p>Olá <strong>${esc(d.operatorName)}</strong>,</p>
       <p>Você tem uma nova reserva de <strong>${esc(d.guestName)}</strong>. ${ask}</p>
       ${talk}${detailsBlock(d, labels)}${button(d.panelUrl, 'Abrir painel de reservas')}`
    : `<p>Hola <strong>${esc(d.operatorName)}</strong>,</p>
       <p>Tienes una nueva reserva de <strong>${esc(d.guestName)}</strong>. ${ask}</p>
       ${talk}${detailsBlock(d, labels)}${button(d.panelUrl, 'Abrir panel de reservas')}`;
  return {
    to: d.operatorEmail,
    subject: d.confirmed
      ? (pt ? `Nova reserva confirmada — ${d.experienceTitle}` : `Nueva reserva confirmada — ${d.experienceTitle}`)
      : (pt ? `Responda: nova reserva — ${d.experienceTitle}` : `Responde: nueva reserva — ${d.experienceTitle}`),
    html: layout(d.confirmed ? (pt ? 'Nova reserva confirmada' : 'Nueva reserva confirmada') : (pt ? 'Nova reserva: falta a sua resposta' : 'Nueva reserva: falta tu respuesta'), '#FA9008', body, '© 2026 NativaGo'),
  };
}

// Reserva confirmada por el operador — al viajero, con punto de encuentro.
export function guestBookingConfirmed(d: BookingMailData): RenderedMail {
  const pt = d.lang === 'pt';
  const labels = pt
    ? { exp: 'Experiência', date: 'Data', people: 'Pessoas', code: 'Código' }
    : { exp: 'Experiencia', date: 'Fecha', people: 'Personas', code: 'Código' };
  const meeting = d.meetingPoint
    ? `<div style="background:#F0FDFA;border-radius:10px;padding:12px 16px;margin:0 0 16px"><p style="margin:0;font-size:12px;font-weight:700;text-transform:uppercase;color:#0F766E">${pt ? 'Ponto de encontro' : 'Punto de encuentro'}</p><p style="margin:4px 0 0">${esc(d.meetingPoint)}</p></div>`
    : '';
  const body = pt
    ? `<p>Olá <strong>${esc(d.guestName)}</strong>,</p>
       <p>Boas notícias: a sua reserva foi <strong>confirmada</strong>. Apresente o QR da sua reserva no check-in e pague o valor diretamente ao operador.</p>
       ${talkFirst(d)}${detailsBlock(d, labels)}${arrival(d)}${meeting}${button(d.voucherUrl, 'Abrir QR de check-in')}`
    : `<p>Hola <strong>${esc(d.guestName)}</strong>,</p>
       <p>Buenas noticias: tu reserva fue <strong>confirmada</strong>. Presenta el QR de tu reserva en el check-in y paga el valor directamente al operador.</p>
       ${talkFirst(d)}${detailsBlock(d, labels)}${arrival(d)}${meeting}${button(d.voucherUrl, 'Abrir QR de check-in')}`;
  return {
    to: d.guestEmail,
    subject: pt ? `Reserva confirmada — ${d.experienceTitle}` : `Reserva confirmada — ${d.experienceTitle}`,
    html: layout(pt ? 'Reserva confirmada' : 'Reserva confirmada', '#10B981', body, '© 2026 NativaGo'),
  };
}

/** Un número brasileño escrito sin país («(22) 99999-0000») lleva el 55; con «+» se respeta el que trae. */
const waLink = (phone: string | null | undefined): string | null => {
  const raw = (phone ?? '').trim();
  const local = raw.replace(/\D/g, '');
  const digits = !raw.startsWith('+') && (local.length === 10 || local.length === 11) ? `55${local}` : local;
  return digits.length >= 10 && digits.length <= 15 ? `https://wa.me/${digits}` : null;
};
const amberBox = (title: string, text: string) => `<div style="background:#FFF7ED;border-radius:10px;padding:12px 16px;margin:0 0 16px"><p style="margin:0;font-weight:700;color:#9A3412">${title}</p><p style="margin:4px 0 0">${text}</p></div>`;

/** Requisitos: en la confirmación y en el aviso de la víspera. Lo normal es que ya los declaró; si tiene una duda, la pregunta. */
function talkFirst(d: BookingMailData): string {
  if (!d.precheck || d.precheck.status === 'cleared') return '';
  const pt = d.lang === 'pt';
  if (d.precheck.status === 'declared') {
    return pt
      ? amberBox('No dia da atividade', 'O centro aplica o próprio formulário de saúde antes de começar. Se alguma resposta pedir liberação médica, leve o atestado. A decisão final é do instrutor.')
      : amberBox('El día de la actividad', 'El centro aplica su propio formulario de salud antes de empezar. Si alguna respuesta pide aprobación médica, lleva el certificado. La decisión final es del instructor.');
  }
  return pt
    ? amberBox('Tire a sua dúvida antes da saída', `Escreva ao operador pelas mensagens da sua reserva. Dúvidas de saúde: consulte o seu médico e leve o atestado ao centro; não escreva dados de saúde nas mensagens. <a href="${esc(d.voucherUrl)}">Abrir as mensagens</a>.`)
    : amberBox('Resuelve tu duda antes de la salida', `Escríbele al operador por los mensajes de tu reserva. Dudas de salud: consulta a tu médico y lleva el certificado al centro; no escribas datos de salud en los mensajes. <a href="${esc(d.voucherUrl)}">Abrir los mensajes</a>.`);
}

// Mensaje nuevo en la conversación. El texto no va en el correo: puede traer algo privado y así se responde en un solo lugar.
export function guestMessageReceived(d: BookingMailData): RenderedMail {
  const pt = d.lang === 'pt';
  const body = `<p>${pt ? 'Olá' : 'Hola'} <strong>${esc(d.guestName)}</strong>,</p>
    <p>${pt ? `Você tem uma mensagem nova sobre <strong>${esc(d.experienceTitle)}</strong> (reserva ${esc(d.bookingCode)}).` : `Tienes un mensaje nuevo sobre <strong>${esc(d.experienceTitle)}</strong> (reserva ${esc(d.bookingCode)}).`}</p>
    ${button(d.voucherUrl, pt ? 'Ler e responder' : 'Leer y responder')}
    <p style="font-size:14px;color:#5b564d">${pt ? 'Responda pela página da reserva, não por este e-mail.' : 'Responde en la página de la reserva, no por este correo.'}</p>`;
  const title = pt ? 'Mensagem nova na sua reserva' : 'Mensaje nuevo en tu reserva';
  return { to: d.guestEmail, subject: `${title} — ${d.experienceTitle}`, html: layout(title, '#0EAEBC', body, '© 2026 NativaGo') };
}
export function operatorMessageReceived(d: BookingMailData): RenderedMail {
  const pt = d.lang === 'pt';
  const body = `<p>${pt ? 'Olá' : 'Hola'} <strong>${esc(d.operatorName)}</strong>,</p>
    <p>${pt ? `<strong>${esc(d.guestName)}</strong> escreveu sobre a reserva ${esc(d.bookingCode)}, <strong>${esc(d.experienceTitle)}</strong>, ${esc(dateLabel(d))}.` : `<strong>${esc(d.guestName)}</strong> escribió sobre la reserva ${esc(d.bookingCode)}, <strong>${esc(d.experienceTitle)}</strong>, ${esc(dateLabel(d))}.`}</p>
    ${button(d.messagesUrl ?? d.panelUrl, pt ? 'Ler e responder' : 'Leer y responder')}`;
  const title = pt ? 'Um viajante escreveu para você' : 'Un viajero te escribió';
  return { to: d.operatorEmail, subject: `${title} — ${d.experienceTitle}`, html: layout(title, '#0EAEBC', body, '© 2026 NativaGo') };
}

// El operador atrasó la salida — al viajero. Lo primero que se lee es la hora nueva.
export function guestDepartureDelayed(d: BookingMailData): RenderedMail {
  const pt = d.lang === 'pt';
  const hour = (x: Date) => x.toLocaleTimeString(pt ? 'pt-BR' : 'es-CO', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: d.timeZone });
  const [now, before] = [hour(d.date), d.originalDate ? hour(d.originalDate) : ''];
  const wa = waLink(d.operatorPhone);
  const body = `<p>${pt ? 'Olá' : 'Hola'} <strong>${esc(d.guestName)}</strong>,</p>
    <p style="font-size:20px;margin:0 0 12px">${pt ? `<strong>${esc(d.experienceTitle)}</strong> agora sai às <strong>${now}</strong>${before ? ` (antes, ${before})` : ''}.` : `<strong>${esc(d.experienceTitle)}</strong> ahora sale a las <strong>${now}</strong>${before ? ` (antes, ${before})` : ''}.`}</p>
    ${d.checkedInAt ? '' : arrival(d)}
    <p>${pt ? 'O seu QR continua valendo. Se o novo horário não servir, você pode cancelar sem custo até a hora da saída.' : 'Tu QR sigue sirviendo. Si la hora nueva no te sirve, puedes cancelar sin costo hasta la hora de salida.'}</p>
    ${button(d.voucherUrl, pt ? 'Ver minha reserva' : 'Ver mi reserva')}${wa ? `<p style="text-align:center"><a href="${wa}">${pt ? 'Falar com o operador' : 'Hablar con el operador'}</a></p>` : ''}`;
  const title = pt ? `Novo horário: ${now}` : `Hora nueva: ${now}`;
  return { to: d.guestEmail, subject: `${title} — ${d.experienceTitle}`, html: layout(title, '#FA9008', body, '© 2026 NativaGo') };
}

// Faltan 24 h o menos y nadie anotó el contacto previo — al viajero.
export function guestPrecheckPending(d: BookingMailData): RenderedMail {
  const pt = d.lang === 'pt';
  const body = `<p>${pt ? 'Olá' : 'Hola'} <strong>${esc(d.guestName)}</strong>,</p>
    <p>${pt ? `Sua atividade <strong>${esc(d.experienceTitle)}</strong> está chegando e a sua dúvida sobre os requisitos ainda está aberta.` : `Tu actividad <strong>${esc(d.experienceTitle)}</strong> se acerca y tu duda sobre los requisitos sigue abierta.`}</p>
    ${talkFirst(d)}${button(d.voucherUrl, pt ? 'Ver minha reserva' : 'Ver mi reserva')}`;
  const title = pt ? 'Tire a sua dúvida antes da saída' : 'Resuelve tu duda antes de la salida';
  return { to: d.guestEmail, subject: `${title} — ${d.experienceTitle}`, html: layout(title, '#FA9008', body, '© 2026 NativaGo') };
}

// Lo mismo — al operador.
export function operatorPrecheckPending(d: BookingMailData): RenderedMail {
  const pt = d.lang === 'pt';
  const body = `<p>${pt ? 'Olá' : 'Hola'} <strong>${esc(d.operatorName)}</strong>,</p>
    <p>${pt ? `Falta pouco para <strong>${esc(d.experienceTitle)}</strong> (reserva ${esc(d.bookingCode)}, ${esc(d.guestName)}) e a dúvida dele sobre os requisitos ainda está aberta.` : `Falta poco para <strong>${esc(d.experienceTitle)}</strong> (reserva ${esc(d.bookingCode)}, ${esc(d.guestName)}) y su duda sobre los requisitos sigue abierta.`}</p>
    <p>${pt ? 'Responda pelas mensagens e marque no painel: liberado, precisa de atestado ou não pode.' : 'Responde por los mensajes y marca en el panel: liberado, necesita certificado médico o no puede.'}</p>
    ${button(d.messagesUrl ?? d.panelUrl, pt ? 'Responder ao viajante' : 'Responder al viajero')}${button(d.panelUrl, pt ? 'Abrir o painel' : 'Abrir el panel')}`;
  const title = pt ? 'Falta responder ao viajante' : 'Falta responderle al viajero';
  return { to: d.operatorEmail, subject: `${title} — ${d.experienceTitle}`, html: layout(title, '#FA9008', body, '© 2026 NativaGo') };
}

// El operador anotó el resultado — al viajero. Solo el resultado: nunca un motivo de salud.
export function guestPrecheckUpdated(d: BookingMailData): RenderedMail {
  const pt = d.lang === 'pt';
  const ok = d.precheck?.status === 'cleared';
  const n = d.precheck?.clearedGuests ?? d.guests;
  const some = ok && n < d.guests ? (pt ? ` Liberadas: ${n} de ${d.guests} pessoas.` : ` Liberadas: ${n} de ${d.guests} personas.`) : '';
  const text = ok
    ? (pt ? `<strong>${esc(d.operatorName)}</strong> confirmou que está tudo certo para a sua atividade.${some} A decisão final é do instrutor, no dia.` : `<strong>${esc(d.operatorName)}</strong> confirmó que todo está listo para tu actividad.${some} La decisión final es del instructor, ese día.`)
    : (pt ? `<strong>${esc(d.operatorName)}</strong> pediu um atestado médico para você participar. Leve no dia e entregue ao centro: não envie à NativaGo nem pelas mensagens.` : `<strong>${esc(d.operatorName)}</strong> pidió un certificado médico para que participes. Llévalo ese día y entrégalo al centro: no lo envíes a NativaGo ni por los mensajes.`);
  const title = ok ? (pt ? 'Tudo certo com o operador' : 'Todo listo con el operador') : (pt ? 'O operador pediu um atestado' : 'El operador pidió un certificado');
  const body = `<p>${pt ? 'Olá' : 'Hola'} <strong>${esc(d.guestName)}</strong>,</p><p>${text}</p>${button(d.voucherUrl, pt ? 'Ver minha reserva' : 'Ver mi reserva')}`;
  return { to: d.guestEmail, subject: `${title} — ${d.experienceTitle}`, html: layout(title, ok ? '#10B981' : '#FA9008', body, '© 2026 NativaGo') };
}

/** Motivo de la cancelación, resaltado. */
function reasonBox(d: BookingMailData): string {
  return d.reason ? `<div style="background:#F8FAFC;border-radius:10px;padding:12px 16px;margin:0 0 16px"><p style="margin:0;font-size:12px;font-weight:700;text-transform:uppercase;color:#94A3B8">Motivo</p><p style="margin:4px 0 0">${esc(d.reason)}</p></div>` : '';
}

// Reserva cancelada — al viajero.
export function guestBookingCancelled(d: BookingMailData): RenderedMail {
  const pt = d.lang === 'pt';
  const reason = reasonBox(d);
  const body = pt
    ? `<p>Olá <strong>${esc(d.guestName)}</strong>,</p>
       <p>A sua reserva de <strong>${esc(d.experienceTitle)}</strong> para ${esc(dateLabel(d))} foi cancelada. Nada foi cobrado.</p>${reason}
       <p>Você pode explorar outras atividades no NativaGo quando quiser.</p>`
    : `<p>Hola <strong>${esc(d.guestName)}</strong>,</p>
       <p>Tu reserva de <strong>${esc(d.experienceTitle)}</strong> para el ${esc(dateLabel(d))} fue cancelada. No se te cobró nada.</p>${reason}
       <p>Puedes explorar otras actividades en NativaGo cuando quieras.</p>`;
  return {
    to: d.guestEmail,
    subject: pt ? `Reserva cancelada — ${d.experienceTitle}` : `Reserva cancelada — ${d.experienceTitle}`,
    html: layout(pt ? 'Sua reserva foi cancelada' : 'Tu reserva fue cancelada', '#EF4444', body, '© 2026 NativaGo'),
  };
}

// Reserva cancelada por el viajero o por soporte — al operador.
export function operatorBookingCancelled(d: BookingMailData): RenderedMail {
  const pt = d.lang === 'pt';
  const late = !!d.cancelledAt && d.date.getTime() - d.cancelledAt.getTime() < 24 * 3_600_000;
  const title = late ? (pt ? 'Cancelamento de última hora' : 'Cancelación de última hora') : 'Reserva cancelada';
  const labels = pt
    ? { exp: 'Experiência', date: 'Data', people: 'Pessoas', code: 'Código' }
    : { exp: 'Experiencia', date: 'Fecha', people: 'Personas', code: 'Código' };
  const body = pt
    ? `<p>Olá <strong>${esc(d.operatorName)}</strong>,</p>
       <p>A reserva de <strong>${esc(d.guestName)}</strong> foi cancelada. O cupo volta a ficar disponível.</p>${reasonBox(d)}${detailsBlock(d, labels)}`
    : `<p>Hola <strong>${esc(d.operatorName)}</strong>,</p>
       <p>La reserva de <strong>${esc(d.guestName)}</strong> fue cancelada. El cupo vuelve a estar disponible.</p>${reasonBox(d)}${detailsBlock(d, labels)}`;
  return {
    to: d.operatorEmail,
    subject: `${title} — ${d.experienceTitle}`,
    html: layout(title, '#EF4444', body, '© 2026 NativaGo'),
  };
}

// Pedido de valoración tras el check-in — al viajero.
export function guestReviewRequest(d: BookingMailData): RenderedMail {
  const pt = d.lang === 'pt';
  const body = pt
    ? `<p>Olá <strong>${esc(d.guestName)}</strong>,</p>
       <p>Esperamos que tenha aproveitado <strong>${esc(d.experienceTitle)}</strong>. A sua opinião ajuda outros viajantes e o operador a melhorar — leva menos de um minuto.</p>
       ${button(d.reviewUrl, 'Avaliar minha experiência')}`
    : `<p>Hola <strong>${esc(d.guestName)}</strong>,</p>
       <p>Esperamos que hayas disfrutado <strong>${esc(d.experienceTitle)}</strong>. Tu opinión ayuda a otros viajeros y a que el operador siga mejorando — toma menos de un minuto.</p>
       ${button(d.reviewUrl, 'Calificar mi experiencia')}`;
  return {
    to: d.guestEmail,
    subject: pt ? `Como foi a sua experiência? — ${d.experienceTitle}` : `Cuéntanos cómo estuvo — ${d.experienceTitle}`,
    html: layout(pt ? 'Como foi a sua experiência?' : '¿Cómo estuvo tu experiencia?', '#FA9008', body, '© 2026 NativaGo'),
  };
}

// Recordatorio ~24 h antes — al viajero: hora, punto de encuentro, QR y pago en el destino.
export function guestBookingReminder(d: BookingMailData): RenderedMail {
  const pt = d.lang === 'pt';
  const labels = pt
    ? { exp: 'Experiência', date: 'Data', people: 'Pessoas', code: 'Código' }
    : { exp: 'Experiencia', date: 'Fecha', people: 'Personas', code: 'Código' };
  const meeting = d.meetingPoint
    ? `<div style="background:#F0FDFA;border-radius:10px;padding:12px 16px;margin:0 0 16px"><p style="margin:0;font-size:12px;font-weight:700;text-transform:uppercase;color:#0F766E">${pt ? 'Ponto de encontro' : 'Punto de encuentro'}</p><p style="margin:4px 0 0">${esc(d.meetingPoint)}</p></div>`
    : '';
  const body = pt
    ? `<p>Olá <strong>${esc(d.guestName)}</strong>,</p>
       <p>Falta pouco para <strong>${esc(d.experienceTitle)}</strong>. Mostre o QR da reserva no check-in e pague o valor diretamente ao operador.</p>
       ${detailsBlock(d, labels)}${arrival(d)}${meeting}${button(d.voucherUrl, 'Abrir QR de check-in')}
       <p style="font-size:12px;color:#64748B">Imprevisto? Fale com o operador <strong>${esc(d.operatorName)}</strong> pela página da reserva.</p>`
    : `<p>Hola <strong>${esc(d.guestName)}</strong>,</p>
       <p>Falta poco para <strong>${esc(d.experienceTitle)}</strong>. Muestra el QR de la reserva en el check-in y paga el valor directamente al operador.</p>
       ${detailsBlock(d, labels)}${arrival(d)}${meeting}${button(d.voucherUrl, 'Abrir QR de check-in')}
       <p style="font-size:12px;color:#64748B">¿Un imprevisto? Habla con el operador <strong>${esc(d.operatorName)}</strong> desde la página de la reserva.</p>`;
  return {
    to: d.guestEmail,
    subject: pt ? `Lembrete: ${d.experienceTitle} — ${dateLabel(d)}` : `Recordatorio: ${d.experienceTitle} — ${dateLabel(d)}`,
    html: layout(pt ? 'Sua experiência está chegando' : 'Tu experiencia se acerca', '#0EAEBC', body, '© 2026 NativaGo'),
  };
}

// Check-in registrado — al viajero. Comprobante y alerta: si no fue él, alguien usó su código.
// Dice cuántas personas y cuánto: si el número no es el real, el viajero lo nota y avisa.
export function guestCheckedIn(d: BookingMailData): RenderedMail {
  const pt = d.lang === 'pt';
  const n = d.arrived ?? d.guests;
  const people = `${n < d.guests ? `${n} de ${d.guests}` : n} ${pt ? (d.guests === 1 ? 'pessoa' : 'pessoas') : (d.guests === 1 ? 'persona' : 'personas')}`;
  const due = d.currency && d.amountDue !== undefined ? new Intl.NumberFormat(pt ? 'pt-BR' : 'es-CO', { style: 'currency', currency: d.currency }).format(d.amountDue) : null;
  const receipt = `<p style="margin:0 0 16px;background:#F8FAFC;border-radius:10px;padding:12px 16px"><strong>${pt ? 'Vieram' : 'Llegaron'}:</strong> ${people}${due ? `<br /><strong>${pt ? 'Valor a pagar ao operador' : 'Valor a pagar al operador'}:</strong> ${esc(due)}` : ''}</p>`;
  const at = (d.checkedInAt ?? new Date()).toLocaleTimeString(pt ? 'pt-BR' : 'es-CO', { hour: '2-digit', minute: '2-digit', timeZone: d.timeZone });
  const body = pt
    ? `<p>Olá <strong>${esc(d.guestName)}</strong>,</p>
       <p>Seu check-in em <strong>${esc(d.experienceTitle)}</strong> foi registrado às <strong>${esc(at)}</strong> (reserva ${esc(d.bookingCode)}). Bom passeio!</p>
       ${receipt}
       <p style="font-size:12px;color:#64748B">O número de pessoas ou o valor não está certo? Não foi você? Responda a este e-mail.</p>`
    : `<p>Hola <strong>${esc(d.guestName)}</strong>,</p>
       <p>Tu check-in en <strong>${esc(d.experienceTitle)}</strong> se registró a las <strong>${esc(at)}</strong> (reserva ${esc(d.bookingCode)}). ¡Buen paseo!</p>
       ${receipt}
       <p style="font-size:12px;color:#64748B">¿El número de personas o el valor no es correcto? ¿No fuiste tú? Responde este correo.</p>`;
  return {
    to: d.guestEmail,
    subject: pt ? `Check-in confirmado — ${d.experienceTitle}` : `Check-in confirmado — ${d.experienceTitle}`,
    html: layout(pt ? 'Check-in confirmado' : 'Check-in confirmado', '#10B981', body, '© 2026 NativaGo'),
  };
}

// ── Avisos al operador que no dependen de una reserva (se envían directo, sin la cola) ──────────────────────────
export interface OperatorNoticeData { operatorName: string; email: string; lang: Lang; panelUrl: string | null }
export type VerificationNotice = 'approve' | 'reject' | 'request_info' | 'suspend' | 'reactivate';

/** Nota del equipo para el operador, resaltada. */
function notesBox(notes: string | null | undefined, pt: boolean): string {
  if (!notes) return '';
  return `<div style="background:#F8FAFC;border-radius:10px;padding:12px 16px;margin:0 0 16px"><p style="margin:0;font-size:12px;font-weight:700;text-transform:uppercase;color:#94A3B8">${pt ? 'Observação da equipe' : 'Nota del equipo'}</p><p style="margin:4px 0 0">${esc(notes)}</p></div>`;
}

export function operatorVerificationNotice(action: VerificationNotice, d: OperatorNoticeData & { notes: string | null }): RenderedMail {
  const pt = d.lang === 'pt';
  const T = {
    approve: pt ? ['Sua conta foi aprovada', 'Conta aprovada', 'Agora você já pode criar suas atividades no painel. Cada atividade nova passa por uma revisão rápida antes de aparecer no site.', '#10B981']
      : ['Tu cuenta fue aprobada', 'Cuenta aprobada', 'Ya puedes crear tus actividades en el panel. Cada actividad nueva pasa por una revisión rápida antes de aparecer en el sitio.', '#10B981'],
    reactivate: pt ? ['Sua conta foi reativada', 'Conta reativada', 'Suas atividades podem voltar a receber reservas.', '#10B981']
      : ['Tu cuenta fue reactivada', 'Cuenta reactivada', 'Tus actividades pueden volver a recibir reservas.', '#10B981'],
    request_info: pt ? ['Precisamos de uma informação', 'Falta uma informação', 'Para concluir a análise da sua conta, precisamos do que está abaixo. Atualize no painel e responderemos logo.', '#FA9008']
      : ['Necesitamos una información', 'Falta una información', 'Para terminar la revisión de tu cuenta necesitamos lo que está abajo. Actualízalo en el panel y te responderemos pronto.', '#FA9008'],
    reject: pt ? ['Sua conta não foi aprovada', 'Conta não aprovada', 'Depois da análise, sua conta de operador não foi aprovada. Se quiser saber mais, responda a este e-mail.', '#EF4444']
      : ['Tu cuenta no fue aprobada', 'Cuenta no aprobada', 'Después de la revisión, tu cuenta de operador no fue aprobada. Si quieres saber más, responde este correo.', '#EF4444'],
    suspend: pt ? ['Sua conta foi suspensa', 'Conta suspensa', 'Sua conta de operador foi suspensa e suas atividades não recebem novas reservas. Responda a este e-mail para falar com a equipe.', '#EF4444']
      : ['Tu cuenta fue suspendida', 'Cuenta suspendida', 'Tu cuenta de operador fue suspendida y tus actividades no reciben nuevas reservas. Responde este correo para hablar con el equipo.', '#EF4444'],
  }[action];
  const [subject, banner, text, color] = T as [string, string, string, string];
  const notes = notesBox(d.notes, pt);
  const cta = d.panelUrl && action !== 'reject' ? button(d.panelUrl, pt ? 'Abrir o painel' : 'Abrir el panel') : '';
  return {
    to: d.email,
    subject: `${subject} — NativaGo`,
    html: layout(banner, color, `<p>${pt ? 'Olá' : 'Hola'} <strong>${esc(d.operatorName)}</strong>,</p><p>${esc(text)}</p>${notes}${cta}`, '© 2026 NativaGo'),
  };
}

export function operatorActivityNotice(status: 'PUBLISHED' | 'REJECTED', d: OperatorNoticeData & { title: string; notes?: string | null }): RenderedMail {
  const pt = d.lang === 'pt';
  const published = status === 'PUBLISHED';
  const text = published
    ? (pt ? `A atividade «${d.title}» foi aprovada e já aparece no site para reservas.` : `La actividad «${d.title}» fue aprobada y ya aparece en el sitio para reservas.`)
    : (pt ? `A atividade «${d.title}» não foi aprovada. Revise textos, fotos e preço no painel e salve: ela volta para análise.` : `La actividad «${d.title}» no fue aprobada. Revisa textos, fotos y precio en el panel y guarda: vuelve a revisión.`);
  const cta = d.panelUrl ? button(d.panelUrl, pt ? 'Abrir o painel' : 'Abrir el panel') : '';
  const notes = published ? '' : notesBox(d.notes, pt);
  return {
    to: d.email,
    subject: published ? (pt ? `Atividade publicada — ${d.title}` : `Actividad publicada — ${d.title}`) : (pt ? `Atividade não aprovada — ${d.title}` : `Actividad no aprobada — ${d.title}`),
    html: layout(published ? (pt ? 'Atividade publicada' : 'Actividad publicada') : (pt ? 'Atividade não aprovada' : 'Actividad no aprobada'), published ? '#10B981' : '#EF4444',
      `<p>${pt ? 'Olá' : 'Hola'} <strong>${esc(d.operatorName)}</strong>,</p><p>${esc(text)}</p>${notes}${cta}`, '© 2026 NativaGo'),
  };
}
