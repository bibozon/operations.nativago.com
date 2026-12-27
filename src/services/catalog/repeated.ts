// Actividades repetidas: mismo título en la misma ciudad (sin acentos, mayúsculas ni signos).
export const activityKey = (title: string, cityId: string) =>
  `${title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}|${cityId}`;

export interface SampleRow { id: string; title: string; cityId: string; operatorId: string; createdAt: Date }

/**
 * Qué ocultar de los datos de EJEMPLO para que cada experiencia salga una sola vez. La siembra corrió dos veces y dio
 * el mismo catálogo a los dos operadores de cada ciudad: aquí se reparten por turnos, así cada operador queda con
 * actividades distintas. Determinista: volver a ejecutarlo sobre el resultado no oculta nada más.
 */
export function repeatedSamples(rows: SampleRow[]): string[] {
  const groups = new Map<string, SampleRow[]>();
  for (const r of rows) groups.set(activityKey(r.title, r.cityId), [...(groups.get(activityKey(r.title, r.cityId)) ?? []), r]);
  const turn = new Map<string, number>();
  const hide: string[] = [];
  for (const key of [...groups.keys()].sort()) {
    const list = groups.get(key)!.sort((a, b) => +a.createdAt - +b.createdAt || a.id.localeCompare(b.id));
    const operators = [...new Set(list.map((r) => r.operatorId))].sort();
    const city = list[0].cityId;
    const n = turn.get(city) ?? 0;
    turn.set(city, n + 1);
    const keep = list.find((r) => r.operatorId === operators[n % operators.length])!;
    hide.push(...list.filter((r) => r !== keep).map((r) => r.id));
  }
  return hide;
}
