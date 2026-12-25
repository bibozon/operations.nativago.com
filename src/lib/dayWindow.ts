// Rango [inicio, fin) del DÍA LOCAL de una actividad, en la zona horaria de su país (America/Sao_Paulo en el piloto).
// Antes el cupo por día usaba setHours(0,0,0,0) en la hora del SERVIDOR (UTC en Vercel): una actividad a las 22:00
// en Búzios (01:00 UTC del día siguiente) se contaba en el cupo del día equivocado.
// Sin dependencias: Intl calcula el desfase de la zona en cada instante (también con horario de verano).

function offsetMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(instant));
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/** Instante UTC de la medianoche local de (año, mes, día) en la zona. */
function localMidnight(y: number, m: number, d: number, timeZone: string): number {
  const guess = Date.UTC(y, m - 1, d);
  let t = guess - offsetMs(guess, timeZone);
  t = guess - offsetMs(t, timeZone); // segunda pasada: corrige si el desfase cambia ese día
  return t;
}

/** Instante UTC de la hora local (AAAA-MM-DD, HH:MM) en la zona; null si la fecha o la hora no existen. */
export function localInstantIn(date: string, time: string, timeZone: string): Date | null {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const tm = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!dm || !tm) return null;
  const [y, m, d] = [Number(dm[1]), Number(dm[2]), Number(dm[3])];
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return null;
  const guess = Date.UTC(y, m - 1, d, Number(tm[1]), Number(tm[2]));
  let t = guess - offsetMs(guess, timeZone);
  t = guess - offsetMs(t, timeZone);
  return new Date(t);
}

/** Medianoche local (AAAA-MM-DD) en la zona; null si la fecha no existe. */
export function localDayStartIn(date: string, timeZone: string): Date | null {
  return localInstantIn(date, '00:00', timeZone);
}

/** Hora local (HH:MM) de un instante en la zona. */
export function localTimeIn(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).format(instant);
}

/** Fecha local (AAAA-MM-DD) de un instante en la zona. */
export function localDateIn(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(instant);
}

export function dayWindowIn(instant: Date, timeZone: string): { start: Date; end: Date } {
  const [y, m, d] = localDateIn(instant, timeZone).split('-').map(Number) as [number, number, number];
  return { start: new Date(localMidnight(y, m, d, timeZone)), end: new Date(localMidnight(y, m, d + 1, timeZone)) };
}

/** Zona válida o la del piloto (nunca lanza: una zona mal cargada no debe tumbar las reservas). */
export function safeTimeZone(name: string | null | undefined, fallback = 'America/Sao_Paulo'): string {
  if (!name) return fallback;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return name;
  } catch {
    return fallback;
  }
}
