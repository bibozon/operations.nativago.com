// Revisión de actividades para el panel nuevo (P25 / J6): qué espera revisión, publicar, no aprobar y retirar.
// Misma escritura, historial y correo que el panel viejo (setExperienceStatus). El permiso lo decide el servicio
// `admin` del panel por la sesión (soporte y superadmin); aquí se valida el estado y se escribe.
import prisma from '@/lib/db';
import type { AuditActor } from '@/lib/auditLog';
import { isDiving, isDivingCourse } from '@/services/catalog/divingRule';
import { waitsForPrepay } from '@/services/catalog/pilotScope';
import { setExperienceStatus } from '@/services/catalog/cms';

export const REVIEW_ACTIONS = ['publish', 'reject', 'unpublish'] as const;
export type ReviewAction = (typeof REVIEW_ACTIONS)[number];
export const isReviewAction = (v: unknown): v is ReviewAction => (REVIEW_ACTIONS as readonly unknown[]).includes(v);

const RULES: Record<ReviewAction, { from: string[]; to: 'PUBLISHED' | 'REJECTED' }> = {
  publish: { from: ['PENDING', 'REJECTED'], to: 'PUBLISHED' },
  reject: { from: ['PENDING'], to: 'REJECTED' },
  // Retirar del sitio una publicada: vuelve al operador con el motivo, como una no aprobada.
  unpublish: { from: ['PUBLISHED'], to: 'REJECTED' },
};
export const MIN_REASON = 5;

export interface ActivityForReview {
  id: string; title: string; description: string; price: number; currency: string; durationMinutes: number; capacity: number;
  city: string | null; category: { name: string; slug: string } | null; meetingPoint: string | null; images: string[]; status: string;
  operator: { id: string; name: string; approved: boolean }; reviewNote: string | null; createdAt: string;
}

/** Último motivo dado a cada actividad no aprobada (vive en el historial, no necesita una columna). */
export async function lastReviewNotes(activityIds: string[]): Promise<Map<string, string>> {
  const notes = new Map<string, string>();
  if (activityIds.length === 0) return notes;
  const logs = await prisma.experienceAuditLog.findMany({
    where: { experienceId: { in: activityIds }, action: 'STATUS_CHANGE' }, orderBy: { createdAt: 'desc' }, select: { experienceId: true, changes: true },
  });
  const seen = new Set<string>();
  for (const l of logs) {
    if (seen.has(l.experienceId)) continue;
    seen.add(l.experienceId); // solo el cambio más reciente: un motivo viejo ya no aplica
    const reason = (l.changes as { reason?: unknown } | null)?.reason;
    if (typeof reason === 'string' && reason) notes.set(l.experienceId, reason);
  }
  return notes;
}

export async function listActivitiesForReview(filter: 'pending' | 'all'): Promise<ActivityForReview[]> {
  const rows = await prisma.experience.findMany({
    where: filter === 'pending' ? { status: 'PENDING' } : {},
    orderBy: { createdAt: filter === 'pending' ? 'asc' : 'desc' }, // la que lleva más tiempo esperando, primero
    take: 200,
    include: {
      city: { select: { name: true } }, category: { select: { name: true, slug: true } },
      operator: { select: { id: true, name: true, verificationStatus: true } },
      country: { select: { defaultCurrency: { select: { code: true } } } },
    },
  });
  const notes = await lastReviewNotes(rows.filter((r) => r.status === 'REJECTED').map((r) => r.id));
  return rows.map((r) => ({
    id: r.id, title: r.title, description: r.description, price: r.price, currency: r.country?.defaultCurrency?.code ?? 'BRL',
    durationMinutes: r.durationMinutes, capacity: r.capacity, city: r.city?.name ?? null, category: r.category ? { name: r.category.name, slug: r.category.slug } : null,
    meetingPoint: r.meetingPoint ?? null, images: r.images ?? [], status: r.status,
    operator: { id: r.operator.id, name: r.operator.name, approved: r.operator.verificationStatus === 'APPROVED' },
    reviewNote: notes.get(r.id) ?? null, createdAt: r.createdAt.toISOString(),
  }));
}

export type DecideResult = { ok: true; status: string; emailSent: boolean; siteRebuild: boolean } | { ok: false; error: 'not_found' | 'invalid_transition' | 'operator_not_approved' | 'notes_required' | 'diving_course' | 'needs_prepay' };

export async function decideActivity(input: { activityId: string; action: ReviewAction; notes: string | null; actor: AuditActor }): Promise<DecideResult> {
  const reason = (input.notes ?? '').trim().slice(0, 1000);
  // Sin motivo, el operador no sabe qué corregir.
  if (input.action !== 'publish' && reason.length < MIN_REASON) return { ok: false, error: 'notes_required' };
  const exp = await prisma.experience.findUnique({ where: { id: input.activityId }, select: { status: true, operatorId: true, title: true, categoryId: true, precheckRequired: true } });
  if (!exp) return { ok: false, error: 'not_found' };
  const rule = RULES[input.action];
  if (!rule.from.includes(exp.status)) return { ok: false, error: 'invalid_transition' };
  if (input.action === 'publish') {
    const category = await prisma.category.findUnique({ where: { id: exp.categoryId }, select: { slug: true } });
    if (isDivingCourse({ title: exp.title, categorySlug: category?.slug })) return { ok: false, error: 'diving_course' };
    if (waitsForPrepay({ title: exp.title, categorySlug: category?.slug })) return { ok: false, error: 'needs_prepay' };
    // Buceo creado antes de la regla (o por el panel viejo): se publica con el contacto previo encendido.
    if (!exp.precheckRequired && isDiving({ title: exp.title, categorySlug: category?.slug })) await prisma.experience.update({ where: { id: input.activityId }, data: { precheckRequired: true } });
    // El catálogo público solo muestra operadores aprobados: publicar antes avisaría algo que no es cierto.
    const op = await prisma.operator.findUnique({ where: { id: exp.operatorId }, select: { verificationStatus: true } });
    if (op?.verificationStatus !== 'APPROVED') return { ok: false, error: 'operator_not_approved' };
  }
  const { emailSent, siteRebuild } = await setExperienceStatus(input.activityId, rule.to, input.actor, input.action === 'publish' ? null : reason);
  return { ok: true, status: rule.to, emailSent, siteRebuild };
}
