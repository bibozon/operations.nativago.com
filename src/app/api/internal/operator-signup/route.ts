import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/db';
import { safeEqual } from '@/lib/secureCompare';
import { checkRateLimit } from '@/lib/rateLimit';
import { REGISTER_I18N } from '@/lib/registerI18n';
import { documentTypeAppliesTo, getLiabilityText } from '@/lib/operatorRegistration';
import { createOperatorAccount, parseOperatorSignup, OPERATOR_PASSWORD_MIN } from '@/services/operator/signup';

// Ruta de SERVICIO A SERVICIO para el registro de operadores desde el sitio público (Astro).
// La lógica de alta es la misma del formulario del CMS (services/operator/signup.ts): cuenta en DRAFT que NativaGo
// revisa. No emite sesión: el operador entra después por «Área do operador».
// Autenticación: `x-service-key` = CMS_SIGNUP_SERVICE_KEY (≥ 32), en tiempo constante; sin la variable la ruta no
// existe (404). Clave propia: quien registra operadores no puede hacer check-ins ni cambiar contraseñas.
// Límites (por instancia, como el resto del CMS): 5 altas cada 15 min por visitante (`x-client-tag`, huella que
// calcula el sitio; sin él cuenta como un visitante anónimo común) y 3 por correo.

export const runtime = 'nodejs';
const MIN_KEY_LENGTH = 32;

function authorized(req: NextRequest): 'ok' | 'missing' | 'denied' {
  const key = process.env.CMS_SIGNUP_SERVICE_KEY ?? '';
  if (key.length < MIN_KEY_LENGTH) return 'missing';
  return safeEqual(req.headers.get('x-service-key'), key) ? 'ok' : 'denied';
}

function deny(state: 'missing' | 'denied') {
  return NextResponse.json({ ok: false }, { status: state === 'missing' ? 404 : 401 });
}

/** Opciones del formulario por país: categorías, ciudades, documentos y el texto de responsabilidad (única fuente). */
export async function GET(req: NextRequest) {
  const auth = authorized(req);
  if (auth !== 'ok') return deny(auth);
  const slug = (req.nextUrl.searchParams.get('country') ?? 'br').toLowerCase();
  const i18n = REGISTER_I18N[slug];
  if (!i18n) return NextResponse.json({ ok: false, error: 'country' }, { status: 404 });

  const country = await prisma.country.findFirst({ where: { domainSlug: slug }, select: { id: true, code: true } });
  if (!country) return NextResponse.json({ ok: false, error: 'country' }, { status: 404 });
  const [cities, documentTypes] = await Promise.all([
    prisma.city.findMany({ where: { countryId: country.id }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
    prisma.documentType.findMany({
      where: { countryId: country.id },
      select: { id: true, code: true, label: true, isRequired: true, validationRegex: true },
    }),
  ]);
  return NextResponse.json(
    {
      ok: true,
      country: country.code,
      passwordMin: OPERATOR_PASSWORD_MIN,
      categories: { NATURAL: i18n.naturalCategories, JURIDICA: i18n.juridicaCategories },
      cities,
      documentTypes: documentTypes.map((d) => ({
        ...d,
        appliesTo: { NATURAL: documentTypeAppliesTo(d.code, 'FREELANCE'), JURIDICA: documentTypeAppliesTo(d.code, 'AGENCY') },
      })),
      liabilityText: getLiabilityText(country.code),
    },
    { headers: { 'cache-control': 'no-store' } },
  );
}

export async function POST(req: NextRequest) {
  const auth = authorized(req);
  if (auth !== 'ok') return deny(auth);

  const clientTag = (req.headers.get('x-client-tag') ?? 'anon').slice(0, 64);
  if (!checkRateLimit(`operator-signup:client:${clientTag}`, 5).ok) {
    return NextResponse.json({ ok: false, error: 'rate_limited' }, { status: 429 });
  }
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return NextResponse.json({ ok: false, error: 'required' }, { status: 400 });

  // El sitio público no sube archivos ni pide la chave PIX (fase 1: NativaGo no paga al operador); el documento se
  // puede pedir en la revisión.
  const parsed = parseOperatorSignup({ ...(body as Record<string, unknown>), licenseDocumentUrl: null, paymentAccount: '' });
  if (!parsed.ok) return NextResponse.json({ ok: false, error: parsed.error }, { status: 400 });
  if (!checkRateLimit(`operator-signup:email:${parsed.input.email}`, 3).ok) {
    return NextResponse.json({ ok: false, error: 'rate_limited' }, { status: 429 });
  }

  const result = await createOperatorAccount(parsed.input);
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error }, { status: result.error === 'email_taken' ? 409 : 400 });
  }
  console.log(`[internal/operator-signup] operador creado en DRAFT (operatorId=${result.created.operator.id})`);
  return NextResponse.json({ ok: true, operatorId: result.created.operator.id, status: 'DRAFT' }, { status: 201 });
}
