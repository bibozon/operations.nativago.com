'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { signAuthToken } from '@/lib/auth';
import { uploadImage } from '@/lib/blob';
import { createOperatorAccount, parseOperatorSignup } from '@/services/operator/signup';
import { REGISTER_ERRORS } from '@/lib/registerI18n';

export type RegisterState = { error: string } | null;

// Firma compatible con useFormState de react-dom (React 18)
export async function registerOperator(
  _prevState: RegisterState,
  formData: FormData,
): Promise<RegisterState> {
  const lang = ((formData.get('lang') as string) ?? 'es') as 'es' | 'pt';
  const err  = REGISTER_ERRORS[lang] ?? REGISTER_ERRORS.es;

  // Documentos dinámicos por país (`doc_<id>`) — la lógica de alta vive en services/operator/signup.ts,
  // compartida con el registro desde el sitio público (/api/internal/operator-signup).
  const documents: Record<string, string> = {};
  for (const [key, value] of formData.entries()) {
    if (key.startsWith('doc_') && typeof value === 'string') documents[key.slice(4)] = value;
  }
  const parsed = parseOperatorSignup({
    prestadorTipo: formData.get('prestadorTipo'),
    categoria: formData.get('categoria'),
    name: formData.get('name'),
    legalRepresentative: formData.get('legalRepresentative'),
    email: formData.get('email'),
    phone: formData.get('phone'),
    password: formData.get('password'),
    cityId: formData.get('cityId'),
    identityDocumentNumber: formData.get('identityDocumentNumber'),
    paymentAccount: formData.get('paymentAccount'),
    liabilityAccepted: formData.get('liabilityAccepted'),
    documents,
  });
  if (!parsed.ok) return { error: parsed.error === 'password' ? err.password : err.required };

  // Subir documento de soporte directamente (sin pasar por /api/upload). No bloquea el registro si falla.
  const file = formData.get('licenseDocument');
  if (file instanceof File && file.size > 0) {
    try {
      parsed.input.licenseDocumentUrl = await uploadImage(file);
    } catch {
      // el equipo puede pedir el documento de nuevo durante la revisión
    }
  }

  const result = await createOperatorAccount(parsed.input);
  if (!result.ok) {
    if (result.error === 'identity') return { error: 'CPF ou CNPJ inválido: confira os números.' };
    if (result.error === 'city') return { error: err.city };
    if (result.error === 'email_taken') return { error: err.email };
    return { error: err.required };
  }
  const { user, operator, role } = result.created;

  const token = signAuthToken({
    userId:       user.id,
    email:        user.email,
    role,
    operatorId:   operator.id,
    operatorRole: 'ADMIN',
    name:         user.name,
  });

  const cookieStore = await cookies();
  cookieStore.set('auth', token, {
    httpOnly: true,
    secure:   process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path:     '/',
    maxAge:   60 * 60 * 24 * 7,
  });

  redirect('/operator/dashboard');
}
