// Ventana del check-in. Sin base de datos: la usan el check-in, la decisión del operador y los correos.

// Desde 2 horas antes del inicio: el check-in es la señal real de asistencia (cuenta para
// la comisión y para las 100 reservas), no puede marcarse semanas antes.
export const CHECKIN_EARLY_MS = 2 * 60 * 60 * 1000;
// Cierra 15 minutos después de la hora reservada, como la puerta de un avión (decisión del dueño, 27-dic-2026): cubre la
// fila y el atraso normal; pasada la salida ya no sirve. El panel usa el mismo valor (nativago-paneles,
// packages/checkin-pass/src/window.ts): si cambia aquí, cambia allá.
export const CHECKIN_LATE_MS = 15 * 60 * 1000;
// Un escaneo hecho SIN SEÑAL llega más tarde: vale la hora en que se leyó, si no pasaron más de 12 horas.
export const OFFLINE_SYNC_MS = 12 * 60 * 60 * 1000;

/** Hora que cuenta para la ventana: la del escaneo si es creíble (no futura ni de hace más de 12 h); si no, ahora. */
export function scanTime(scannedAt: number | null | undefined, now: number): number {
  return typeof scannedAt === 'number' && Number.isFinite(scannedAt) && scannedAt <= now && now - scannedAt <= OFFLINE_SYNC_MS ? scannedAt : now;
}
