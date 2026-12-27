// Registro de operador: UNA sola implementación para los dos caminos que crean cuentas de operador.
//  - El formulario del CMS (`src/app/register/operator/actions.ts`, server action con cookie y redirección).
//  - El sitio público Astro (`/api/internal/operator-signup`, servidor a servidor).
// Crea en una transacción: User (OPERATOR_FREELANCE | OPERATOR_AGENCY, contraseña bcrypt 12) + Operator
// (verificationStatus DRAFT: NativaGo lo revisa antes de publicar) + OperatorMember ADMIN + documentos por país.
import bcrypt from 'bcryptjs';
import { isValidBrIdentity } from '@/lib/brDocuments';
import prisma from '@/lib/db';
import { operatorTypeFromPrestadorTipo, type PrestadorTipo } from '@/lib/operatorRegistration';

export const OPERATOR_PASSWORD_MIN = 8;
export const OPERATOR_PASSWORD_MAX = 200;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_TEXT = 200;

export type OperatorSignupError = 'required' | 'password' | 'city' | 'email' | 'email_taken' | 'identity';

export type OperatorSignupInput = {
  prestadorTipo: PrestadorTipo;
  categoria: string;
  name: string;
  legalRepresentative: string;
  email: string;
  phone: string;
  password: string;
  cityId: string;
  identityDocumentNumber: string;
  paymentAccount: string;
  liabilityAccepted: boolean;
  licenseDocumentUrl: string | null;
  /** Valor por id de DocumentType (campos `doc_<id>` del formulario). */
  documents: Record<string, string>;
};

const text = (v: unknown, max = MAX_TEXT) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Normaliza y valida (puro, sin base). Correo en minúsculas para que el @unique detecte duplicados. */
export function parseOperatorSignup(raw: Record<string, unknown>):
  | { ok: true; input: OperatorSignupInput }
  | { ok: false; error: OperatorSignupError } {
  const prestadorTipo: PrestadorTipo = raw.prestadorTipo === 'JURIDICA' ? 'JURIDICA' : 'NATURAL';
  const email = text(raw.email).toLowerCase();
  const password = typeof raw.password === 'string' ? raw.password : '';
  const documents: Record<string, string> = {};
  if (raw.documents && typeof raw.documents === 'object') {
    for (const [id, value] of Object.entries(raw.documents as Record<string, unknown>)) {
      const v = text(value);
      if (v && /^[a-z0-9]{1,40}$/i.test(id)) documents[id] = v;
    }
  }
  const input: OperatorSignupInput = {
    prestadorTipo,
    categoria: text(raw.categoria, 40),
    name: text(raw.name),
    legalRepresentative: prestadorTipo === 'JURIDICA' ? text(raw.legalRepresentative) : '',
    email,
    phone: text(raw.phone, 40),
    password,
    cityId: text(raw.cityId, 40),
    identityDocumentNumber: text(raw.identityDocumentNumber, 40),
    paymentAccount: text(raw.paymentAccount),
    liabilityAccepted: raw.liabilityAccepted === true || raw.liabilityAccepted === 'on',
    licenseDocumentUrl: typeof raw.licenseDocumentUrl === 'string' ? raw.licenseDocumentUrl : null,
    documents,
  };
  if (!input.name || !input.email || !password || !input.cityId || !input.identityDocumentNumber || !input.liabilityAccepted) {
    return { ok: false, error: 'required' };
  }
  if (!EMAIL_RE.test(email)) return { ok: false, error: 'email' };
  if (password.length < OPERATOR_PASSWORD_MIN || password.length > OPERATOR_PASSWORD_MAX) return { ok: false, error: 'password' };
  return { ok: true, input };
}

export type CreatedOperator = {
  user: { id: number; email: string; name: string | null };
  operator: { id: string };
  role: 'OPERATOR_AGENCY' | 'OPERATOR_FREELANCE';
};

/** Crea la cuenta. Errores esperados como valor (ciudad inválida, correo ya usado); el resto se propaga. */
export async function createOperatorAccount(
  input: OperatorSignupInput,
): Promise<{ ok: true; created: CreatedOperator } | { ok: false; error: OperatorSignupError }> {
  const city = await prisma.city.findUnique({ where: { id: input.cityId }, select: { countryId: true } });
  if (!city?.countryId) return { ok: false, error: 'city' };

  // Brasil: CPF o CNPJ con dígitos verificadores correctos (nivel 1; que exista y sea suyo lo confirma el equipo).
  const country = await prisma.country.findUnique({ where: { id: city.countryId }, select: { code: true } });
  if (country?.code === 'BR' && !isValidBrIdentity(operatorTypeFromPrestadorTipo(input.prestadorTipo), input.identityDocumentNumber)) return { ok: false, error: 'identity' };

  const existing = await prisma.user.findUnique({ where: { email: input.email } });
  if (existing) return { ok: false, error: 'email_taken' };

  const operatorType = operatorTypeFromPrestadorTipo(input.prestadorTipo);
  const role = operatorType === 'AGENCY' ? ('OPERATOR_AGENCY' as const) : ('OPERATOR_FREELANCE' as const);
  const hashedPassword = await bcrypt.hash(input.password, 12);
  const now = new Date();

  let user: CreatedOperator['user'];
  let operator: CreatedOperator['operator'];
  try {
    ({ user, operator } = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          name: input.name,
          email: input.email,
          password: hashedPassword,
          role,
          operatorTermsAccepted: true,
          operatorTermsAcceptedAt: now,
        },
      });
      const operator = await tx.operator.create({
        data: {
          name: input.name,
          email: input.email,
          phone: input.phone || null,
          cityId: input.cityId,
          countryId: city.countryId,
          type: operatorType,
          verificationStatus: 'DRAFT',
          licenseNumber: input.identityDocumentNumber,
          licenseDocument: input.licenseDocumentUrl,
          categoria: input.categoria || null,
          legalRepresentative: input.legalRepresentative || null,
          paymentAccount: input.paymentAccount || null,
          liabilityAccepted: true,
          liabilityAcceptedAt: now,
          userId: user.id,
        },
      });
      await tx.operatorMember.create({ data: { operatorId: operator.id, userId: user.id, role: 'ADMIN' } });
      return { user, operator };
    }));
  } catch (e) {
    // P2002 = @unique violado: dos registros simultáneos con el mismo correo.
    if (typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002') {
      return { ok: false, error: 'email_taken' };
    }
    throw e;
  }

  // Documentos por país (solo los tipos que existen para el país de la ciudad).
  const types = await prisma.documentType.findMany({ where: { countryId: city.countryId }, select: { id: true } });
  const docs = types
    .map((t) => (input.documents[t.id] ? { operatorId: operator.id, documentTypeId: t.id, value: input.documents[t.id] } : null))
    .filter((d): d is { operatorId: string; documentTypeId: string; value: string } => d !== null);
  if (docs.length > 0) await prisma.operatorDocument.createMany({ data: docs });

  return { ok: true, created: { user: { id: user.id, email: user.email, name: user.name }, operator: { id: operator.id }, role } };
}
