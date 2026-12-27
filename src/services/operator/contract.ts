// Termo de adesão del operador (piloto, Fase 1). El PDF se arma CADA VEZ que alguien autorizado lo pide y nunca se
// guarda: antes se escribía en `public/contracts/` (cualquiera con la dirección lo abría, y en Vercel esa carpeta es
// de solo lectura, así que además fallaba). R-LEG3 / R-LEG4.
// Contiene solo lo que el operador declaró y aceptó en el registro (getLiabilityText) con sus datos y la fecha. No
// añade cláusulas que él no vio: las que recomiende el abogado entran por ese texto, con una versión nueva.
import PDFDocument from 'pdfkit';
import prisma from '@/lib/db';
import { getLiabilityText } from '@/lib/operatorRegistration';

/** Desde cuándo rige el texto actual de Brasil. Si el texto cambia, cambia esta fecha y se pide aceptarlo de nuevo. */
export const BR_TERMS_SINCE = new Date('2026-12-25T03:00:00Z');

export type ContractError = 'not_found' | 'not_accepted' | 'old_terms' | 'not_available';
export interface ContractData {
  operatorId: string; name: string; kind: 'AGENCY' | 'FREELANCE'; legalRepresentative: string | null; identity: string | null;
  documents: { label: string; value: string }[]; city: string | null; email: string; acceptedAt: Date; text: string;
}

export async function contractData(operatorId: string): Promise<{ ok: true; data: ContractData } | { ok: false; error: ContractError }> {
  const op = await prisma.operator.findUnique({
    where: { id: operatorId },
    select: {
      id: true, name: true, type: true, email: true, legalRepresentative: true, licenseNumber: true, liabilityAccepted: true, liabilityAcceptedAt: true,
      city: { select: { name: true } }, country: { select: { code: true } }, documents: { select: { value: true, documentType: { select: { code: true, label: true } } } },
    },
  });
  if (!op) return { ok: false, error: 'not_found' };
  if (op.country?.code !== 'BR') return { ok: false, error: 'not_available' };
  if (!op.liabilityAccepted || !op.liabilityAcceptedAt) return { ok: false, error: 'not_accepted' };
  if (op.liabilityAcceptedAt < BR_TERMS_SINCE) return { ok: false, error: 'old_terms' };
  return { ok: true, data: {
    operatorId: op.id, name: op.name, kind: op.type, legalRepresentative: op.legalRepresentative, identity: op.licenseNumber, email: op.email, city: op.city?.name ?? null,
    documents: (op.documents ?? []).filter((d) => !['CPF', 'CNPJ'].includes(d.documentType.code)).map((d) => ({ label: d.documentType.label, value: d.value })),
    acceptedAt: op.liabilityAcceptedAt, text: getLiabilityText('BR'),
  } };
}

export function renderContractPdf(c: ContractData, issuedAt = new Date()): Promise<Buffer> {
  const when = (d: Date) => new Intl.DateTimeFormat('pt-BR', { dateStyle: 'long', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(d);
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 56, info: { Title: `Termo de adesão — ${c.name}`, Author: 'NativaGo' } });
    const chunks: Buffer[] = [];
    doc.on('data', (b: Buffer) => chunks.push(b));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    const row = (label: string, value: string | null) => {
      if (value) doc.font('Helvetica-Bold').text(`${label}: `, { continued: true }).font('Helvetica').text(value);
    };
    doc.font('Helvetica-Bold').fontSize(18).text('Termo de adesão do operador');
    doc.font('Helvetica').fontSize(11).fillColor('#555').text('NativaGo · piloto na Região dos Lagos').fillColor('#000').moveDown(1.5);
    doc.fontSize(11);
    row(c.kind === 'AGENCY' ? 'Empresa' : 'Operador', c.name);
    row('Representante legal', c.legalRepresentative);
    row(c.kind === 'AGENCY' ? 'CNPJ' : 'CPF', c.identity);
    for (const d of c.documents) row(d.label, d.value);
    row('Cidade', c.city);
    row('E-mail', c.email);
    doc.moveDown(1.2).font('Helvetica-Bold').fontSize(13).text('Declaração do operador').moveDown(0.4);
    doc.font('Helvetica').fontSize(11).text(c.text, { align: 'justify', lineGap: 3 });
    doc.moveDown(1.2);
    row('Aceita eletronicamente em', `${when(c.acceptedAt)} (horário de Brasília)`);
    doc.moveDown(2).fontSize(9).fillColor('#555').text(`Referência ${c.operatorId}. Via emitida em ${when(issuedAt)}. Contém dados pessoais: guarde com cuidado.`);
    doc.end();
  });
}

export async function buildOperatorContract(operatorId: string): Promise<{ ok: true; fileName: string; pdf: Buffer } | { ok: false; error: ContractError }> {
  const c = await contractData(operatorId);
  if (!c.ok) return c;
  return { ok: true, fileName: `termo-de-adesao-${operatorId}.pdf`, pdf: await renderContractPdf(c.data) };
}

/** Respuesta HTTP del PDF: descarga, sin caché. */
export const pdfResponse = (r: { fileName: string; pdf: Buffer }) => new Response(new Uint8Array(r.pdf), {
  status: 200,
  headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${r.fileName}"`, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
});
