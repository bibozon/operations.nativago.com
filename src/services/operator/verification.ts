// Verificación de operadores: UNA implementación para la pantalla del CMS (/admin/operators/verification) y la ruta
// interna del panel nuevo (/api/internal/admin/operators). Antes la lógica vivía dentro de la acción de la página.
import { requestSiteRebuild } from '@/services/site/rebuild';
import type { VerificationStatus } from '@prisma/client';
import prisma from '@/lib/db';
import { isValidBrIdentity } from '@/lib/brDocuments';
import { getOperatorReviewState, type OperatorReviewState } from '@/lib/operatorStatus';
import { buildOperatorContract } from '@/services/operator/contract';
import { notifyOperatorVerification } from '@/services/notifications/operatorNotices';

export const VERIFICATION_ACTIONS = ['approve', 'reject', 'request_info', 'suspend', 'mark_pending', 'reactivate'] as const;
export type VerificationAction = (typeof VERIFICATION_ACTIONS)[number];
export const isVerificationAction = (v: unknown): v is VerificationAction => (VERIFICATION_ACTIONS as readonly unknown[]).includes(v);

/** Desde qué estados se permite cada acción (antes la pantalla las mostraba así, pero el servidor no lo comprobaba). */
const ALLOWED_FROM: Record<VerificationAction, VerificationStatus[]> = {
  approve: ['DRAFT', 'PENDING', 'INFO_NEEDED'],
  reject: ['DRAFT', 'PENDING', 'INFO_NEEDED'],
  request_info: ['DRAFT', 'PENDING', 'INFO_NEEDED'],
  mark_pending: ['DRAFT', 'INFO_NEEDED'],
  suspend: ['APPROVED', 'DRAFT', 'PENDING', 'INFO_NEEDED'],
  reactivate: ['SUSPENDED'],
};
const TARGET: Record<VerificationAction, VerificationStatus> = {
  approve: 'APPROVED', reject: 'REJECTED', request_info: 'INFO_NEEDED', mark_pending: 'PENDING', suspend: 'SUSPENDED', reactivate: 'APPROVED',
};

export type VerificationResult = { ok: true; status: VerificationStatus; contractGenerated?: boolean; emailSent?: boolean } | { ok: false; error: 'not_found' | 'invalid_transition' };

export async function applyVerification(args: { operatorId: string; action: VerificationAction; notes?: string | null }): Promise<VerificationResult> {
  const op = await prisma.operator.findUnique({ where: { id: args.operatorId }, select: { id: true, verificationStatus: true } });
  if (!op) return { ok: false, error: 'not_found' };
  if (!ALLOWED_FROM[args.action].includes(op.verificationStatus)) return { ok: false, error: 'invalid_transition' };
  const notes = (args.notes ?? '').trim().slice(0, 1000) || null;
  const status = TARGET[args.action];
  const clearsNotes = args.action === 'approve' || args.action === 'mark_pending' || args.action === 'reactivate';
  await prisma.operator.update({
    where: { id: op.id },
    data: { verificationStatus: status, ...(args.action === 'request_info' ? { reviewNotes: notes } : clearsNotes ? { reviewNotes: null } : {}) },
  });
  // El catálogo público solo muestra operadores aprobados: entrar o salir de ese estado cambia el sitio.
  if (status === 'APPROVED' || op.verificationStatus === 'APPROVED') await requestSiteRebuild(`operador ${op.id} → ${status}`);
  // «Marcar listo para análisis» es interno: no se avisa. El resto, al correo del operador (sin bloquear la acción).
  const notify = () => (args.action === 'mark_pending' ? Promise.resolve(undefined) : notifyOperatorVerification(op.id, args.action, args.action === 'approve' || args.action === 'reactivate' ? null : notes));
  if (args.action !== 'approve') return { ok: true, status, emailSent: await notify() };
  let contractGenerated = true;
  try {
    // El termo se arma al pedirlo; aquí solo se comprueba que ya se puede emitir, para avisar a tiempo si no.
    contractGenerated = (await buildOperatorContract(op.id)).ok;
  } catch (e) {
    console.error('Failed to generate operator contract for', op.id, e);
    contractGenerated = false;
  }
  return { ok: true, status, contractGenerated, emailSent: await notify() };
}

export interface OperatorForReview {
  id: string;
  name: string;
  type: string;
  email: string | null;
  phone: string | null;
  city: string | null;
  verificationStatus: VerificationStatus;
  reviewState: OperatorReviewState;
  /** CPF/CNPJ con dígitos correctos (Brasil); null si no aplica. No prueba que exista: es un aviso para quien revisa. */
  identityValid: boolean | null;
  missingDocuments: string[];
  documents: { label: string; value: string }[];
  licenseNumber: string | null;
  hasLicenseDocument: boolean;
  reviewNotes: string | null;
  createdAt: string;
}

/** Operadores por revisar (DRAFT/PENDING/INFO_NEEDED) o todos, con su estado de revisión calculado. */
export async function listOperatorsForReview(filter: 'review' | 'all'): Promise<OperatorForReview[]> {
  const [operators, documentTypes] = await Promise.all([
    prisma.operator.findMany({
      where: filter === 'review' ? { verificationStatus: { in: ['DRAFT', 'PENDING', 'INFO_NEEDED'] } } : {},
      orderBy: { createdAt: 'desc' },
      take: 300,
      include: { documents: { include: { documentType: true } }, city: { select: { name: true } }, country: { select: { code: true } } },
    }),
    prisma.documentType.findMany(),
  ]);
  return operators.map((op) => {
    const required = documentTypes.filter((d) => d.countryId === op.countryId);
    const review = getOperatorReviewState(op, required, op.documents);
    return {
      id: op.id, name: op.name, type: op.type, email: op.email, phone: op.phone, city: op.city?.name ?? null,
      verificationStatus: op.verificationStatus, reviewState: review.state, identityValid: op.country?.code === 'BR' ? isValidBrIdentity(op.type, op.licenseNumber ?? '') : null, missingDocuments: review.missingDocumentLabels,
      documents: op.documents.map((d) => ({ label: d.documentType.label, value: d.value })),
      licenseNumber: op.licenseNumber, hasLicenseDocument: Boolean(op.licenseDocument), reviewNotes: op.reviewNotes,
      createdAt: op.createdAt.toISOString(),
    };
  });
}
