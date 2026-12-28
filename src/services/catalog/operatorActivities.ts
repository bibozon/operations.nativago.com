// Actividades de UN operador para el panel nuevo (J3): listar, crear, editar, fotos y disponibilidad por día.
// La ruta interna (/api/internal/activities) recibe el operador que corresponde a la sesión (el servicio `activities`
// del panel decide el permiso); aquí se aplican las reglas y se escribe. Crear y editar usan createExperience /
// updateExperience (cms.ts): misma validación de país y mismo historial (ExperienceAuditLog) que el panel viejo.
// Reglas:
//  - Solo un operador APROBADO crea actividades; toda actividad nueva entra PENDING (la aprueba soporte, RN-EXP-09).
//  - Una actividad RECHAZADA que se corrige vuelve sola a revisión (PENDING). Una publicada sigue publicada; el
//    cambio queda en el historial (riesgo R-ACT1: ver diseño).
//  - Piloto sin cobro: con gasto previo del operador queda en borrador (DRAFT) hasta la Fase 2 (pilotScope.ts).
//  - Horarios en la zona del país de la actividad (America/Sao_Paulo en el piloto), nunca en la del servidor.
//  - Quien publica horarios vende SOLO esas salidas; quien nunca publicó, cualquier hora con el cupo del día.
//  - No se quita un horario si tiene personas reservadas a esa hora, ni si el cupo que queda ese día es menor que las personas ya reservadas.
import prisma from '@/lib/db';
import type { AuditActor } from '@/lib/auditLog';
import { dayWindowIn, localDateIn, localDayStartIn, localInstantIn, localTimeIn, safeTimeZone } from '@/lib/dayWindow';
import { uploadPhoto, type PhotoError } from '@/lib/photo';
import { lastReviewNotes } from '@/services/catalog/activityReview';
import { sameDeparture, usesSchedule } from '@/services/booking/capacity';
import { isDiving, isDivingCourse } from '@/services/catalog/divingRule';
import { prepaidBookings, waitsForPrepay } from '@/services/catalog/pilotScope';
import { activityKey } from '@/services/catalog/repeated';
import { createExperience, setExperienceStatus, updateExperience } from '@/services/catalog/cms';

export type ActivityError = 'invalid' | 'not_found' | 'not_approved' | 'duplicate' | 'diving_course' | 'invalid_city' | 'invalid_category' | 'too_many_photos'
  | 'slot_exists' | 'slot_past' | 'has_bookings' | PhotoError;

export const MAX_PHOTOS = 8;
const HOLD_REASON = 'Espera a la Fase 2: tiene gasto previo y la reserva aún no se cobra';
export const MAX_SLOT_CAPACITY = 50; // regla del esquema (AvailabilitySlot.capacity)
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

export interface ActivityInput {
  title: string; description: string; price: number; durationMinutes: number; capacity: number;
  cityId: string; categoryId: string; meetingPoint: string | null;
  /** Hablar con el viajero antes de la salida (buceo: siempre) y lo que él lee antes de reservar. */
  precheckRequired: boolean; requirements: string | null;
}

export interface ActivityView extends ActivityInput {
  /** Venta por horarios: `none` = nunca publicó (vale el cupo del día), `open` = tiene salidas, `ended` = se le acabaron: no vende. */
  schedule: 'none' | 'open' | 'ended'; lastDeparture: string | null;
  id: string; status: string; images: string[]; meetingPointPhoto: string | null; cityName: string; categoryName: string; categorySlug: string; reviewNote: string | null; updatedAt: string | null;
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().replace(/\s+\n/g, '\n').slice(0, max) : '');
const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);

/** Valida los campos; con `partial`, solo los presentes. Precio con 2 decimales; números enteros donde corresponde. */
export function parseActivityInput(raw: Record<string, unknown>, partial: boolean): { ok: true; value: Partial<ActivityInput> } | { ok: false; fields: string[] } {
  const value: Partial<ActivityInput> = {};
  const bad: string[] = [];
  const has = (k: string) => !partial || raw[k] !== undefined;
  if (has('title')) { const t = str(raw.title, 120); t.length >= 5 ? (value.title = t) : bad.push('title'); }
  if (has('description')) { const d = str(raw.description, 5000); d.length >= 20 ? (value.description = d) : bad.push('description'); }
  if (has('price')) { const p = num(raw.price); Number.isFinite(p) && p > 0 && p <= 1_000_000 ? (value.price = Math.round(p * 100) / 100) : bad.push('price'); }
  if (has('durationMinutes')) { const d = num(raw.durationMinutes); Number.isInteger(d) && d >= 15 && d <= 24 * 60 ? (value.durationMinutes = d) : bad.push('durationMinutes'); }
  if (has('capacity')) { const c = num(raw.capacity); Number.isInteger(c) && c >= 1 && c <= 500 ? (value.capacity = c) : bad.push('capacity'); }
  if (has('cityId')) { typeof raw.cityId === 'string' && ID_RE.test(raw.cityId) ? (value.cityId = raw.cityId) : bad.push('cityId'); }
  if (has('categoryId')) { typeof raw.categoryId === 'string' && ID_RE.test(raw.categoryId) ? (value.categoryId = raw.categoryId) : bad.push('categoryId'); }
  if (has('meetingPoint')) { const m = str(raw.meetingPoint ?? '', 500); value.meetingPoint = m || null; }
  // Opcionales también al crear: un panel anterior no los envía.
  if (raw.precheckRequired !== undefined) { typeof raw.precheckRequired === 'boolean' ? (value.precheckRequired = raw.precheckRequired) : bad.push('precheckRequired'); }
  if (raw.requirements !== undefined) { value.requirements = str(raw.requirements ?? '', 1500) || null; }
  return bad.length ? { ok: false, fields: bad } : { ok: true, value };
}

async function operatorOf(operatorId: string) {
  return prisma.operator.findUnique({
    where: { id: operatorId },
    select: { id: true, name: true, verificationStatus: true, countryId: true, country: { select: { defaultCurrency: { select: { code: true } }, timezone: { select: { ianaName: true } } } } },
  });
}

const ownActivity = (operatorId: string, id: string) =>
  ID_RE.test(id) ? prisma.experience.findFirst({ where: { id, operatorId }, include: { city: { select: { name: true } }, category: { select: { name: true, slug: true } }, country: { select: { timezone: { select: { ianaName: true } } } } } }) : Promise.resolve(null);

function view(e: any, reviewNote: string | null = null, last: Date | null = null, now = new Date(), tz = 'America/Sao_Paulo'): ActivityView {
  return {
    schedule: last ? (last > now ? 'open' : 'ended') : 'none', lastDeparture: last ? localDateIn(last, tz) : null,
    id: e.id, title: e.title, description: e.description, price: e.price, durationMinutes: e.durationMinutes, capacity: e.capacity,
    cityId: e.cityId, categoryId: e.categoryId, meetingPoint: e.meetingPoint ?? null, meetingPointPhoto: e.meetingPointPhoto ?? null,
    precheckRequired: e.precheckRequired ?? false, requirements: e.requirements ?? null,
    status: e.status, images: e.images ?? [], cityName: e.city?.name ?? '', categoryName: e.category?.name ?? '', categorySlug: e.category?.slug ?? '', reviewNote,
    updatedAt: e.updatedAt ? new Date(e.updatedAt).toISOString() : null,
  };
}

/** Ciudad del país del operador y categoría existente (el <select> del panel puede venir manipulado). */
async function checkRefs(countryId: string, v: Partial<ActivityInput>): Promise<ActivityError | null> {
  if (v.cityId) { const c = await prisma.city.findUnique({ where: { id: v.cityId }, select: { countryId: true } }); if (!c || c.countryId !== countryId) return 'invalid_city'; }
  if (v.categoryId) { const c = await prisma.category.findUnique({ where: { id: v.categoryId }, select: { id: true } }); if (!c) return 'invalid_category'; }
  return null;
}

/** Buceo: los cursos no se venden aquí, y lo demás exige contacto previo (divingRule.ts). */
async function diving(title: string, categoryId: string): Promise<{ course: boolean; tank: boolean; waits: boolean }> {
  const c = await prisma.category.findUnique({ where: { id: categoryId }, select: { slug: true } });
  const a = { title, categorySlug: c?.slug };
  return { course: isDivingCourse(a), tank: isDiving(a), waits: waitsForPrepay(a) };
}

/** El mismo operador no publica dos veces la misma actividad (mismo título y ciudad): confunde y ensucia el catálogo. */
async function isRepeated(operatorId: string, title: string, cityId: string, exceptId?: string): Promise<boolean> {
  const mine = await prisma.experience.findMany({ where: { operatorId }, select: { id: true, title: true, cityId: true } });
  return mine.some((e) => e.id !== exceptId && activityKey(e.title, e.cityId) === activityKey(title, cityId));
}

export async function listActivities(operatorId: string) {
  const op = await operatorOf(operatorId);
  if (!op) return null;
  const [activities, cities, categories, lasts] = await Promise.all([
    prisma.experience.findMany({ where: { operatorId }, orderBy: { createdAt: 'desc' }, include: { city: { select: { name: true } }, category: { select: { name: true, slug: true } } } }),
    op.countryId ? prisma.city.findMany({ where: { countryId: op.countryId }, orderBy: { name: 'asc' }, select: { id: true, name: true } }) : Promise.resolve([]),
    prisma.category.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true, slug: true } }),
    prisma.availabilitySlot.groupBy({ by: ['experienceId'], where: { experience: { operatorId } }, _max: { startTime: true } }),
  ]);
  const lastOf = new Map(lasts.map((l) => [l.experienceId, l._max.startTime]));
  const tz = safeTimeZone(op.country?.timezone?.ianaName);
  const notes = await lastReviewNotes(activities.filter((a) => a.status === 'REJECTED').map((a) => a.id));
  return {
    operator: { id: op.id, name: op.name, approved: op.verificationStatus === 'APPROVED' },
    currency: op.country?.defaultCurrency?.code ?? 'BRL',
    timeZone: tz,
    prepaid: prepaidBookings(),
    activities: activities.map((a) => view(a, notes.get(a.id) ?? null, lastOf.get(a.id) ?? null, new Date(), tz)), cities, categories,
  };
}

export async function createActivity(operatorId: string, raw: Record<string, unknown>, actor: AuditActor):
  Promise<{ ok: true; activity: ActivityView } | { ok: false; error: ActivityError; fields?: string[] }> {
  const parsed = parseActivityInput(raw, false);
  if (!parsed.ok) return { ok: false, error: 'invalid', fields: parsed.fields };
  // Pregunta obligatoria del piloto: «si no aparece, ¿pierdes dinero que ya gastaste?».
  if (!prepaidBookings() && typeof raw.upfrontCost !== 'boolean') return { ok: false, error: 'invalid', fields: ['upfrontCost'] };
  const op = await operatorOf(operatorId);
  if (!op?.countryId) return { ok: false, error: 'not_found' };
  if (op.verificationStatus !== 'APPROVED') return { ok: false, error: 'not_approved' };
  const refs = await checkRefs(op.countryId, parsed.value);
  if (refs) return { ok: false, error: refs };
  const v = parsed.value as ActivityInput;
  const dive = await diving(v.title, v.categoryId);
  if (dive.course) return { ok: false, error: 'diving_course' };
  if (await isRepeated(operatorId, v.title, v.cityId)) return { ok: false, error: 'duplicate' };
  const created = await createExperience({ ...v, precheckRequired: dive.tank || v.precheckRequired === true, operatorId, images: [] }, actor,
    dive.waits || (!prepaidBookings() && raw.upfrontCost === true) ? 'DRAFT' : 'PENDING');
  const full = await ownActivity(operatorId, created.id);
  return { ok: true, activity: view(full ?? created) };
}

export async function updateActivity(operatorId: string, id: string, raw: Record<string, unknown>, actor: AuditActor):
  Promise<{ ok: true; activity: ActivityView; backToReview: boolean; onHold: boolean } | { ok: false; error: ActivityError; fields?: string[] }> {
  const parsed = parseActivityInput(raw, true);
  if (!parsed.ok) return { ok: false, error: 'invalid', fields: parsed.fields };
  const upfront = typeof raw.upfrontCost === 'boolean' ? raw.upfrontCost : null;
  if (Object.keys(parsed.value).length === 0 && upfront === null) return { ok: false, error: 'invalid', fields: [] };
  const existing = await ownActivity(operatorId, id);
  if (!existing?.countryId) return { ok: false, error: 'not_found' };
  const refs = await checkRefs(existing.countryId, parsed.value);
  if (refs) return { ok: false, error: refs };
  // Solo si cambia el título o la ciudad: una repetida que ya existía se puede seguir editando.
  const title = parsed.value.title ?? existing.title, cityId = parsed.value.cityId ?? existing.cityId;
  const dive = await diving(title, parsed.value.categoryId ?? existing.categoryId);
  if (dive.course) return { ok: false, error: 'diving_course' };
  if (dive.tank) parsed.value.precheckRequired = true;
  if (activityKey(title, cityId) !== activityKey(existing.title, existing.cityId) && (await isRepeated(operatorId, title, cityId, id))) return { ok: false, error: 'duplicate' };
  if (Object.keys(parsed.value).length > 0) await updateExperience(id, parsed.value, actor);
  // Con gasto previo espera a la Fase 2 (también si ya estaba publicada). Un borrador sale a revisión cuando el operador dice que no.
  const onHold = dive.waits || (!prepaidBookings() && (upfront === true || (existing.status === 'DRAFT' && upfront === null)));
  const backToReview = !onHold && ['REJECTED', 'DRAFT'].includes(existing.status);
  if (backToReview) await setExperienceStatus(id, 'PENDING', actor);
  else if (onHold && existing.status !== 'DRAFT') await setExperienceStatus(id, 'DRAFT', actor, HOLD_REASON);
  return { ok: true, activity: view(await ownActivity(operatorId, id)), backToReview, onHold };
}

/** Foto nueva: al final de la galería (o como foto del punto de encuentro, que reemplaza la anterior). */
export async function addPhoto(operatorId: string, id: string, file: Blob, kind: 'gallery' | 'meeting', actor: AuditActor):
  Promise<{ ok: true; url: string; images: string[] } | { ok: false; error: ActivityError }> {
  const existing = await ownActivity(operatorId, id);
  if (!existing) return { ok: false, error: 'not_found' };
  if (kind === 'gallery' && existing.images.length >= MAX_PHOTOS) return { ok: false, error: 'too_many_photos' };
  const up = await uploadPhoto(file);
  if (!up.ok) return up;
  const images = kind === 'gallery' ? [...existing.images, up.url] : existing.images;
  await updateExperience(id, kind === 'gallery' ? { images } : { meetingPointPhoto: up.url }, actor);
  return { ok: true, url: up.url, images };
}

/** Reordenar o quitar fotos: la lista nueva solo puede tener fotos que ya son de la actividad (nunca URLs ajenas). */
export async function setPhotos(operatorId: string, id: string, urls: unknown, actor: AuditActor):
  Promise<{ ok: true; images: string[] } | { ok: false; error: ActivityError }> {
  const existing = await ownActivity(operatorId, id);
  if (!existing) return { ok: false, error: 'not_found' };
  if (!Array.isArray(urls) || urls.some((u) => typeof u !== 'string' || !existing.images.includes(u)) || new Set(urls).size !== urls.length) return { ok: false, error: 'invalid' };
  await updateExperience(id, { images: urls as string[] }, actor);
  return { ok: true, images: urls as string[] };
}

export interface SlotView { id: string; date: string; time: string; capacity: number }
export interface DayView { date: string; slots: SlotView[]; capacity: number; booked: number }

/** Horarios y reservas de los próximos `days` días (máx. 120), agrupados por fecha local. */
export async function listSlots(operatorId: string, id: string, now: Date, days = 60): Promise<{ ok: true; timeZone: string; baseCapacity: number; scheduled: boolean; days: DayView[] } | { ok: false; error: ActivityError }> {
  const exp = await ownActivity(operatorId, id);
  if (!exp) return { ok: false, error: 'not_found' };
  const tz = safeTimeZone(exp.country?.timezone?.ianaName);
  const from = dayWindowIn(now, tz).start;
  const until = new Date(from.getTime() + Math.min(Math.max(days, 1), 120) * 86_400_000);
  const [slots, bookings, scheduled] = await Promise.all([
    prisma.availabilitySlot.findMany({ where: { experienceId: id, date: { gte: from, lt: until } }, orderBy: { startTime: 'asc' } }),
    prisma.booking.findMany({ where: { experienceId: id, date: { gte: from, lt: until }, status: { not: 'CANCELLED' } }, select: { date: true, guests: true } }),
    usesSchedule(prisma, id),
  ]);
  const byDay = new Map<string, DayView>();
  const day = (d: string) => byDay.get(d) ?? byDay.set(d, { date: d, slots: [], capacity: 0, booked: 0 }).get(d)!;
  for (const s of slots) { const d = day(localDateIn(new Date(s.startTime), tz)); d.slots.push({ id: s.id, date: d.date, time: localTimeIn(new Date(s.startTime), tz), capacity: s.capacity }); d.capacity += s.capacity; }
  for (const b of bookings) day(localDateIn(new Date(b.date), tz)).booked += b.guests;
  for (const d of byDay.values()) if (d.slots.length === 0) d.capacity = scheduled ? 0 : exp.capacity;
  return { ok: true, timeZone: tz, baseCapacity: exp.capacity, scheduled, days: [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date)) };
}

/** Tope de una repetición: medio año. */
export const MAX_REPEAT_DAYS = 184;

/** Fechas AAAA-MM-DD entre dos días (incluidos) que caen en esos días de la semana (0 = domingo). null si no son válidas. */
export function repeatDates(from: string, until: string, weekdays: unknown): string[] | null {
  const utc = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? Date.parse(`${d}T00:00:00Z`) : NaN);
  const [a, b] = [utc(from), utc(until)];
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a || (b - a) / 86_400_000 > MAX_REPEAT_DAYS) return null;
  if (!Array.isArray(weekdays) || weekdays.length === 0 || weekdays.some((w) => !Number.isInteger(w) || w < 0 || w > 6)) return null;
  const out: string[] = [];
  for (let t = a; t <= b; t += 86_400_000) if (weekdays.includes(new Date(t).getUTCDay())) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** Agrega un horario o, con `until` y `weekdays`, la misma hora en varios días. Los que ya existen se dejan como están. */
export async function addSlot(operatorId: string, id: string, raw: Record<string, unknown>, now: Date):
  Promise<{ ok: true; slot: SlotView; added?: number; skipped?: number } | { ok: false; error: ActivityError }> {
  const exp = await ownActivity(operatorId, id);
  if (!exp) return { ok: false, error: 'not_found' };
  const tz = safeTimeZone(exp.country?.timezone?.ianaName);
  const date = typeof raw.date === 'string' ? raw.date : '';
  const time = typeof raw.time === 'string' ? raw.time : '';
  const capacity = num(raw.capacity);
  const dayStart = localDayStartIn(date, tz);
  const startTime = localInstantIn(date, time, tz);
  if (!dayStart || !startTime || !Number.isInteger(capacity) || capacity < 1 || capacity > MAX_SLOT_CAPACITY) return { ok: false, error: 'invalid' };
  if (raw.until !== undefined) {
    const dates = repeatDates(date, String(raw.until), raw.weekdays);
    if (!dates?.length) return { ok: false, error: 'invalid' };
    const data = dates.map((d) => ({ experienceId: id, date: localDayStartIn(d, tz)!, startTime: localInstantIn(d, time, tz)!, capacity })).filter((x) => x.startTime > now);
    if (!data.length) return { ok: false, error: 'slot_past' };
    const { count } = await prisma.availabilitySlot.createMany({ data, skipDuplicates: true });
    if (count === 0) return { ok: false, error: 'slot_exists' };
    return { ok: true, slot: { id: '', date: localDateIn(data[0].startTime, tz), time, capacity }, added: count, skipped: data.length - count };
  }
  if (startTime.getTime() <= now.getTime()) return { ok: false, error: 'slot_past' };
  try {
    const s = await prisma.availabilitySlot.create({ data: { experienceId: id, date: dayStart, startTime, capacity } });
    return { ok: true, slot: { id: s.id, date, time, capacity } };
  } catch (e) {
    if ((e as { code?: string }).code === 'P2002') return { ok: false, error: 'slot_exists' };
    throw e;
  }
}

export async function removeSlot(operatorId: string, id: string, slotId: string): Promise<{ ok: true } | { ok: false; error: ActivityError; booked?: number }> {
  const exp = await ownActivity(operatorId, id);
  if (!exp || !ID_RE.test(slotId)) return { ok: false, error: 'not_found' };
  const tz = safeTimeZone(exp.country?.timezone?.ianaName);
  return prisma.$transaction(async (tx) => {
    const slot = await tx.availabilitySlot.findFirst({ where: { id: slotId, experienceId: id } });
    if (!slot) return { ok: false as const, error: 'not_found' as const };
    const { start, end } = dayWindowIn(new Date(slot.startTime), tz);
    const [daySlots, bookings, any] = await Promise.all([
      tx.availabilitySlot.findMany({ where: { experienceId: id, date: { gte: start, lt: end } } }),
      tx.booking.findMany({ where: { experienceId: id, date: { gte: start, lt: end }, status: { not: 'CANCELLED' } }, select: { date: true, guests: true } }),
      tx.availabilitySlot.findFirst({ where: { experienceId: id, NOT: { id: slotId } }, select: { id: true } }),
    ]);
    // Personas que ya reservaron ESA salida: se quedarían sin ella.
    const here = bookings.reduce((n, b) => n + (sameDeparture(new Date(b.date), new Date(slot.startTime)) ? b.guests : 0), 0);
    if (here > 0) return { ok: false as const, error: 'has_bookings' as const, booked: here };
    const others = daySlots.filter((s) => s.id !== slotId);
    // Sin otros horarios en ningún día, la actividad vuelve a vender por cupo diario (0 = sin límite).
    const left = others.length > 0 || any ? others.reduce((n, s) => n + s.capacity, 0) : exp.capacity || Infinity;
    const b = bookings.reduce((n, x) => n + x.guests, 0);
    if (b > 0 && left < b) return { ok: false as const, error: 'has_bookings' as const, booked: b };
    await tx.availabilitySlot.delete({ where: { id: slotId } });
    return { ok: true as const };
  }, { isolationLevel: 'Serializable' });
}

/** Quita una salida y todas las siguientes a esa misma hora. Las que ya tienen reservas se conservan y se informan. */
export async function removeSlotsFrom(operatorId: string, id: string, slotId: string): Promise<{ ok: true; removed: number; kept: number } | { ok: false; error: ActivityError }> {
  const exp = await ownActivity(operatorId, id);
  if (!exp || !ID_RE.test(slotId)) return { ok: false, error: 'not_found' };
  const tz = safeTimeZone(exp.country?.timezone?.ianaName);
  return prisma.$transaction(async (tx) => {
    const first = await tx.availabilitySlot.findFirst({ where: { id: slotId, experienceId: id } });
    if (!first) return { ok: false as const, error: 'not_found' as const };
    const time = localTimeIn(new Date(first.startTime), tz);
    const [following, bookings] = await Promise.all([
      tx.availabilitySlot.findMany({ where: { experienceId: id, date: { gte: first.date } }, select: { id: true, startTime: true } }),
      tx.booking.findMany({ where: { experienceId: id, date: { gte: first.startTime }, status: { not: 'CANCELLED' } }, select: { date: true } }),
    ]);
    const same = following.filter((s) => localTimeIn(new Date(s.startTime), tz) === time);
    const free = same.filter((s) => !bookings.some((b) => sameDeparture(new Date(b.date), new Date(s.startTime))));
    await tx.availabilitySlot.deleteMany({ where: { id: { in: free.map((s) => s.id) } } });
    return { ok: true as const, removed: free.length, kept: same.length - free.length };
  }, { isolationLevel: 'Serializable' });
}
