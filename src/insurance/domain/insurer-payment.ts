/** Cómo se le paga a una aseguradora: por su enlace, por transferencia o por ambos. */
export type ModoDePago = 'link' | 'transfer' | 'both' | 'none';

export interface DatosDePagoDeLaAseguradora {
  paymentUrl: string | null;
  paymentAlias: string | null;
  paymentCbu: string | null;
  paymentHolder: string | null;
}

/** Alias bancario: 6 a 20 caracteres, letras, dígitos, punto o guion, sin espacios. */
export const ALIAS_REGEX = /^[A-Za-z0-9.-]{6,20}$/;

const PESOS_BLOQUE_1 = [7, 1, 3, 9, 7, 1, 3];
const PESOS_BLOQUE_2 = [3, 9, 7, 1, 3, 9, 7, 1, 3, 9, 7, 1, 3];

function digitoVerificador(digitos: string, pesos: number[]): number {
  const suma = pesos.reduce(
    (acc, peso, i) => acc + peso * Number(digitos[i]),
    0,
  );
  return (10 - (suma % 10)) % 10;
}

/** CBU de 22 dígitos con los dos dígitos verificadores correctos. */
export function esCbuValido(cbu: string): boolean {
  if (!/^[0-9]{22}$/.test(cbu)) return false;
  return (
    digitoVerificador(cbu.slice(0, 7), PESOS_BLOQUE_1) === Number(cbu[7]) &&
    digitoVerificador(cbu.slice(8, 21), PESOS_BLOQUE_2) === Number(cbu[21])
  );
}

export function esAliasValido(alias: string): boolean {
  return ALIAS_REGEX.test(alias);
}

/**
 * Regla de los datos de transferencia de una aseguradora: el alias y el CBU son
 * opcionales, pero si hay alguno hace falta el titular (a quién se le transfiere).
 * Devuelve el mensaje del primer problema o `null` si está bien.
 */
export function problemaDeLaTransferencia(
  datos: DatosDePagoDeLaAseguradora,
): string | null {
  if (datos.paymentAlias !== null && !esAliasValido(datos.paymentAlias)) {
    return 'Alias: de 6 a 20 caracteres, sólo letras, números, puntos y guiones';
  }
  if (datos.paymentCbu !== null && !esCbuValido(datos.paymentCbu)) {
    return 'CBU: tiene que tener 22 dígitos y un dígito verificador válido';
  }
  const hayDestino = datos.paymentAlias !== null || datos.paymentCbu !== null;
  if (hayDestino && !datos.paymentHolder?.trim()) {
    return 'Titular: indicá a nombre de quién está el alias o el CBU';
  }
  if (!hayDestino && datos.paymentHolder?.trim()) {
    return 'Titular: sin alias ni CBU no hay a qué asociarlo';
  }
  return null;
}

/** Qué le ofrece «Pagar» al admin: el enlace, la transferencia (alias/CBU) o ambos. */
export function modoDePago(datos: DatosDePagoDeLaAseguradora): ModoDePago {
  const link = datos.paymentUrl !== null;
  const transfer = datos.paymentAlias !== null || datos.paymentCbu !== null;
  if (link && transfer) return 'both';
  if (link) return 'link';
  return transfer ? 'transfer' : 'none';
}
