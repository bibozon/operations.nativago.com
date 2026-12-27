import { beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { state } from './fakes/db';
import { isValidBrIdentity, isValidCnpj, isValidCpf } from '@/lib/brDocuments';
import { createOperatorAccount, parseOperatorSignup } from '@/services/operator/signup';
import { buildOperatorContract } from '@/services/operator/contract';
import { GET as adminPdf } from '@/app/api/internal/admin/contract/route';
import { GET as teamPdf } from '@/app/api/internal/team/contract/route';

const KEY = 'a'.repeat(40);
const get = (path: string, key = KEY) => new NextRequest(`http://cms.test/api/internal/${path}`, { headers: { 'x-service-key': key } });

describe('CPF y CNPJ', () => {
  it('dígitos verificadores, con o sin puntos; repetidos no valen', () => {
    for (const ok of ['529.982.247-25', '52998224725']) expect(isValidCpf(ok), ok).toBe(true);
    for (const bad of ['529.982.247-24', '111.111.111-11', '123', '', '5299822472a']) expect(isValidCpf(bad), bad).toBe(false);
    // Numérico, con letras (ejemplo de la Receita) y el primero emitido con letras (31-jul-2026).
    for (const ok of ['11.222.333/0001-81', '12.ABC.345/01DE-35', '12abc34501de35', '00.000.000/E08G-12']) expect(isValidCnpj(ok), ok).toBe(true);
    for (const bad of ['11.222.333/0001-80', '12.ABC.345/01DE-36', '00.000.000/0000-00', '12.ABC.345/01DE-3A']) expect(isValidCnpj(bad), bad).toBe(false);
    expect(isValidBrIdentity('AGENCY', '529.982.247-25')).toBe(false);
  });
});

describe('termo de adesão', () => {
  beforeEach(() => {
    process.env.CMS_ADMIN_SERVICE_KEY = KEY;
    process.env.CMS_TEAM_SERVICE_KEY = KEY;
    const op = { id: 'opA', name: 'Marina Conceição', type: 'FREELANCE', email: 'm@x.com', legalRepresentative: null, licenseNumber: '529.982.247-25', liabilityAccepted: true,
      liabilityAcceptedAt: new Date('2026-12-27T12:00:00Z'), city: { name: 'Arraial do Cabo' }, country: { code: 'BR' }, documents: [{ value: '19.01', documentType: { code: 'CADASTUR', label: 'Cadastur' } }] };
    state.operators = new Map([['opA', op], ['old', { ...op, id: 'old', liabilityAcceptedAt: new Date('2026-07-01') }], ['no', { ...op, id: 'no', liabilityAccepted: false }]]);
    state.members = [];
    state.users = [];
  });
  it('arma un PDF real, sin escribir archivos ni direcciones públicas', async () => {
    const r = await buildOperatorContract('opA');
    expect(r.ok && r.pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(state.operators.get('opA').contractUrl).toBeUndefined();
  });
  it('no inventa: sin aceptación o con un texto anterior, no hay termo', async () => {
    expect(await buildOperatorContract('no')).toEqual({ ok: false, error: 'not_accepted' });
    expect(await buildOperatorContract('old')).toEqual({ ok: false, error: 'old_terms' });
    expect(await buildOperatorContract('nada')).toEqual({ ok: false, error: 'not_found' });
  });
  it('solo con la clave del servicio; descarga sin caché', async () => {
    for (const [handler, path] of [[adminPdf, 'admin/contract'], [teamPdf, 'team/contract']] as const) {
      expect((await handler(get(`${path}?operatorId=opA`, 'z'.repeat(40)))).status).toBe(401);
      const res = await handler(get(`${path}?operatorId=opA`));
      expect([res.status, res.headers.get('content-type'), res.headers.get('cache-control')]).toEqual([200, 'application/pdf', 'private, no-store']);
      expect((await handler(get(`${path}?operatorId=old`))).status).toBe(409);
    }
  });
});

it('el registro rechaza un CPF mal escrito en Brasil', async () => {
  state.users = [];
  state.countries = [{ id: 'br', domainSlug: 'br', code: 'BR' }];
  state.cities = [{ id: 'c1', name: 'Búzios', countryId: 'br' }];
  const p = parseOperatorSignup({ prestadorTipo: 'NATURAL', name: 'Ana', email: 'a@x.com', password: '12345678', cityId: 'c1', identityDocumentNumber: '123.456.789-00', liabilityAccepted: true });
  expect(p.ok && (await createOperatorAccount(p.input))).toEqual({ ok: false, error: 'identity' });
});
