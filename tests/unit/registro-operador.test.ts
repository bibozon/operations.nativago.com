import { beforeEach, describe, expect, it } from 'vitest';
import bcrypt from 'bcryptjs';
import { NextRequest } from 'next/server';
import { state } from './fakes/db';
import { parseOperatorSignup } from '@/services/operator/signup';
import { GET, POST } from '@/app/api/internal/operator-signup/route';

const KEY = 'k'.repeat(40);
let tag = 0;
const req = (method: 'GET' | 'POST', body?: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`http://cms.test/api/internal/operator-signup${method === 'GET' ? '?country=br' : ''}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-service-key': KEY, 'x-client-tag': `t${++tag}`, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const valid = {
  prestadorTipo: 'NATURAL',
  categoria: 'GUIA',
  name: 'Ana Guia',
  email: 'Ana@Exemplo.com ',
  phone: '+55 22 99999-0000',
  password: 'senha-segura-1',
  cityId: 'c-buzios',
  identityDocumentNumber: '123.456.789-00',
  liabilityAccepted: true,
  documents: { dt1: 'BR-12345', otro: 'x' },
};

beforeEach(() => {
  process.env.CMS_SIGNUP_SERVICE_KEY = KEY;
  state.users = [];
  state.operators = new Map();
  state.members = [];
  state.operatorDocuments = [];
  state.countries = [{ id: 'br', domainSlug: 'br', code: 'BR' }];
  state.cities = [{ id: 'c-buzios', name: 'Búzios', countryId: 'br' }];
  state.documentTypes = [{ id: 'dt1', countryId: 'br', code: 'CADASTUR', label: 'Cadastur', isRequired: false, validationRegex: null }];
});

describe('registro de operador (servicio compartido)', () => {
  it('normaliza el correo y exige los obligatorios, la aceptación y 8+ caracteres', () => {
    const ok = parseOperatorSignup(valid);
    expect(ok.ok && ok.input.email).toBe('ana@exemplo.com');
    expect(parseOperatorSignup({ ...valid, liabilityAccepted: false })).toEqual({ ok: false, error: 'required' });
    expect(parseOperatorSignup({ ...valid, password: 'curta' })).toEqual({ ok: false, error: 'password' });
    expect(parseOperatorSignup({ ...valid, email: 'sin-arroba' })).toEqual({ ok: false, error: 'email' });
    const juridica = parseOperatorSignup({ ...valid, prestadorTipo: 'JURIDICA', legalRepresentative: 'Rep' });
    expect(juridica.ok && juridica.input.legalRepresentative).toBe('Rep');
    const natural = parseOperatorSignup({ ...valid, legalRepresentative: 'ignorado' });
    expect(natural.ok && natural.input.legalRepresentative).toBe('');
  });
});

describe('/api/internal/operator-signup', () => {
  it('sin clave configurada no existe (404); con clave equivocada, 401', async () => {
    delete process.env.CMS_SIGNUP_SERVICE_KEY;
    expect((await POST(req('POST', valid))).status).toBe(404);
    process.env.CMS_SIGNUP_SERVICE_KEY = KEY;
    expect((await POST(req('POST', valid, { 'x-service-key': 'otra'.repeat(10) }))).status).toBe(401);
  });

  it('GET: opciones del formulario de Brasil con el texto de responsabilidad del CMS', async () => {
    const res = await GET(req('GET'));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.cities).toEqual([{ id: 'c-buzios', name: 'Búzios' }]);
    expect(body.categories.NATURAL.length).toBeGreaterThan(0);
    expect(body.documentTypes[0].appliesTo).toEqual({ NATURAL: true, JURIDICA: true });
    expect(body.liabilityText).toContain('autoridades brasileiras');
    // Fase 1 del piloto: 100 % al operador en el destino y 10 % por check-in; nada del 15 %/85 % de la Fase 2.
    expect(body.liabilityText).toContain('recebo 100% do valor da atividade diretamente do cliente');
    expect(body.liabilityText).toContain('10% por reserva com check-in confirmado');
    expect(body.liabilityText).not.toMatch(/15%|85%|Termos e Condições/);
  });

  it('POST crea usuario + operador en DRAFT + miembro ADMIN + documentos del país, con contraseña bcrypt', async () => {
    const res = await POST(req('POST', valid));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, status: 'DRAFT' });
    const user = state.users[0];
    expect(user.email).toBe('ana@exemplo.com');
    expect(user.role).toBe('OPERATOR_FREELANCE');
    expect(await bcrypt.compare('senha-segura-1', user.password)).toBe(true);
    const op = state.operators.get(body.operatorId);
    expect(op).toMatchObject({ verificationStatus: 'DRAFT', type: 'FREELANCE', countryId: 'br', paymentAccount: null, licenseDocument: null });
    expect(state.members).toEqual([expect.objectContaining({ operatorId: body.operatorId, userId: user.id, role: 'ADMIN' })]);
    expect(state.operatorDocuments).toEqual([{ operatorId: body.operatorId, documentTypeId: 'dt1', value: 'BR-12345' }]);
  });

  it('el sitio público no puede fijar la chave PIX ni el documento', async () => {
    const res = await POST(req('POST', { ...valid, paymentAccount: 'pix@x.com', licenseDocumentUrl: 'https://evil/x.pdf' }));
    const { operatorId } = await res.json();
    expect(state.operators.get(operatorId)).toMatchObject({ paymentAccount: null, licenseDocument: null });
  });

  it('correo ya registrado → 409; ciudad desconocida → 400 city; datos incompletos → 400', async () => {
    expect((await POST(req('POST', { ...valid, email: 'dup@x.com' }))).status).toBe(201);
    expect((await POST(req('POST', { ...valid, email: 'DUP@x.com' }))).status).toBe(409);
    const city = await POST(req('POST', { ...valid, email: 'b@x.com', cityId: 'nope' }));
    expect([city.status, (await city.json()).error]).toEqual([400, 'city']);
    expect((await POST(req('POST', { ...valid, email: 'c@x.com', name: '' }))).status).toBe(400);
    expect(state.users.length).toBe(1);
  });

  it('límite por visitante: el 6.º intento en 15 min → 429', async () => {
    const h = { 'x-client-tag': 'mismo-visitante' };
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await POST(req('POST', { ...valid, email: `v${i}@x.com` }, h))).status);
    expect(codes.slice(0, 5).every((c) => c === 201)).toBe(true);
    expect(codes[5]).toBe(429);
  });
});
