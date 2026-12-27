// Actividades repetidas: mismo título en la misma ciudad (sin acentos, mayúsculas ni signos).
export const activityKey = (title: string, cityId: string) =>
  `${title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}|${cityId}`;
