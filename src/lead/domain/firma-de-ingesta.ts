import { createHmac, timingSafeEqual } from 'node:crypto';

/** Ventana en que la marca de tiempo del pedido es válida (hacia atrás y hacia adelante). */
export const VENTANA_DE_FIRMA_MS = 5 * 60_000;

const PREFIJO = 'sha256=';
const HEX_SHA256 = /^[0-9a-f]{64}$/i;
const SEGUNDOS_UNIX = /^\d{10}$/;

export enum ResultadoDeFirma {
  VALIDA = 'valid',
  /** Faltan cabeceras o no tienen la forma esperada. */
  MALFORMADA = 'malformed',
  FUERA_DE_VENTANA = 'expired',
  NO_COINCIDE = 'mismatch',
}

/**
 * El HMAC-SHA256 en hex de `<marca de tiempo>.<ip del visitante>.<cuerpo crudo>`.
 * La IP es la de `X-Lead-Client-Ip` tal como llega, o vacía si no viene la cabecera.
 */
export function firmarIngesta(
  secreto: string,
  marcaDeTiempo: string,
  ipDelVisitante: string,
  cuerpo: Buffer | string,
): string {
  return createHmac('sha256', secreto)
    .update(marcaDeTiempo)
    .update('.')
    .update(ipDelVisitante)
    .update('.')
    .update(cuerpo)
    .digest('hex');
}

/** La marca de tiempo de la cabecera en milisegundos; sólo se aceptan segundos Unix. */
function aMilisegundos(marca: string): number | null {
  return SEGUNDOS_UNIX.test(marca) ? Number(marca) * 1000 : null;
}

/**
 * Verifica la firma del pedido de la landing (`X-Lead-Signature: sha256=<hex>`
 * sobre `<X-Lead-Timestamp>.<X-Lead-Client-Ip>.<cuerpo crudo>`). La comparación
 * es en tiempo constante. La marca de tiempo y la IP se firman junto con el
 * cuerpo para que nadie pueda renovarla ni cambiar la IP sin el secreto.
 */
export function verificarFirmaDeIngesta(entrada: {
  secreto: string;
  cuerpo: Buffer | string;
  firma: string | undefined;
  marcaDeTiempo: string | undefined;
  /** La cabecera `X-Lead-Client-Ip` tal como llegó; vacía si no vino. */
  ipDelVisitante: string;
  ahora: Date;
}): ResultadoDeFirma {
  const { secreto, cuerpo, firma, marcaDeTiempo, ipDelVisitante, ahora } =
    entrada;
  if (!firma?.startsWith(PREFIJO) || !marcaDeTiempo) {
    return ResultadoDeFirma.MALFORMADA;
  }
  const hex = firma.slice(PREFIJO.length);
  const marcaMs = aMilisegundos(marcaDeTiempo);
  if (!HEX_SHA256.test(hex) || marcaMs === null) {
    return ResultadoDeFirma.MALFORMADA;
  }
  if (Math.abs(ahora.getTime() - marcaMs) > VENTANA_DE_FIRMA_MS) {
    return ResultadoDeFirma.FUERA_DE_VENTANA;
  }
  const esperada = Buffer.from(
    firmarIngesta(secreto, marcaDeTiempo, ipDelVisitante, cuerpo),
    'hex',
  );
  const recibida = Buffer.from(hex, 'hex');
  return recibida.length === esperada.length &&
    timingSafeEqual(recibida, esperada)
    ? ResultadoDeFirma.VALIDA
    : ResultadoDeFirma.NO_COINCIDE;
}
