// CPF y CNPJ: dígitos verificadores (L4b, nivel 1). Dice si el número está BIEN ESCRITO, no si existe ni de quién es:
// eso lo confirma el equipo. Desde jul-2026 la Receita emite CNPJ con letras (12 primeras posiciones alfanuméricas;
// cada carácter vale su código ASCII - 48 y los dos últimos siguen siendo números). Misma regla en el sitio
// (nativa-go.br: src/domain/operator-signup/br-documents.ts); si cambia una, cambia la otra.
const clean = (v: string) => v.toUpperCase().replace(/[.\-/\s]/g, '');
const digit = (sum: number) => (sum % 11 < 2 ? 0 : 11 - (sum % 11));
const weigh = (chars: string, weights: number[]) => weights.reduce((n, w, i) => n + (chars.charCodeAt(i) - 48) * w, 0);

export function isValidCpf(value: string): boolean {
  const v = clean(value);
  if (!/^\d{11}$/.test(v) || /^(\d)\1{10}$/.test(v)) return false;
  const a = digit(weigh(v, [10, 9, 8, 7, 6, 5, 4, 3, 2]));
  const b = digit(weigh(v, [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]));
  return v.endsWith(`${a}${b}`);
}

export function isValidCnpj(value: string): boolean {
  const v = clean(value);
  if (!/^[0-9A-Z]{12}\d{2}$/.test(v) || /^(.)\1{13}$/.test(v)) return false;
  const a = digit(weigh(v, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]));
  const b = digit(weigh(v, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]));
  return v.endsWith(`${a}${b}`);
}

/** Empresa → CNPJ; persona → CPF. */
export const isValidBrIdentity = (kind: 'AGENCY' | 'FREELANCE', value: string): boolean => (kind === 'AGENCY' ? isValidCnpj(value) : isValidCpf(value));
