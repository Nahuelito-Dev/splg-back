import {
  ERRORES_PERMANENTES,
  MotivoDeDescarte,
  TipoDeErrorDelCorreo,
} from './domain/email-outbox';

/** Espera tras el primer fallo; se duplica en cada intento hasta el tope. */
export const ESPERA_BASE_MS = 30_000;
export const ESPERA_MAXIMA_MS = 60 * 60_000;
/** Espera tras un 429: el SDK no entrega `retry-after`, así que es fija. */
export const ESPERA_POR_LIMITE_MS = 15_000;
/** Variación aleatoria de la espera (±20 %) para que los reintentos no se junten. */
export const JITTER = 0.2;

function conJitter(ms: number, azar: () => number): number {
  return Math.round(ms * (1 + (azar() * 2 - 1) * JITTER));
}

/** Espera antes del intento número `intento + 1`: `min(30 s · 2^(n−1), 1 h)` ± 20 %. */
export function esperaDeReintento(
  intento: number,
  azar: () => number = Math.random,
): number {
  const n = Math.max(1, intento);
  const base = Math.min(ESPERA_BASE_MS * 2 ** (n - 1), ESPERA_MAXIMA_MS);
  return conJitter(base, azar);
}

export type Decision =
  | {
      accion: 'reintentar';
      esperaMs: number;
      /** Si el intento se cuenta contra `max_attempts`. */
      cuenta: boolean;
    }
  | { accion: 'fallar' }
  | { accion: 'descartar'; motivo: MotivoDeDescarte };

export interface DatosDelFallo {
  kind: TipoDeErrorDelCorreo;
  /** Intentos hechos, contando el que acaba de fallar. */
  intentos: number;
  maxIntentos: number;
  expiraEn: Date | null;
  ahora: Date;
}

/**
 * Qué hacer con un correo cuyo envío falló. Los permanentes (destinatario
 * inválido, rechazo, plantilla que no arma) fallan en el acto; el límite del
 * proveedor y la falta de configuración no gastan intentos y sólo los frena la
 * vigencia del correo; el resto reintenta con espera creciente hasta el tope.
 */
export function decidirTrasFallo(
  datos: DatosDelFallo,
  azar: () => number = Math.random,
): Decision {
  const { kind, intentos, maxIntentos, expiraEn, ahora } = datos;
  if (ERRORES_PERMANENTES.has(kind)) return { accion: 'fallar' };

  const sinTope =
    kind === TipoDeErrorDelCorreo.RATE_LIMITED ||
    kind === TipoDeErrorDelCorreo.CONFIG;
  if (!sinTope && intentos >= maxIntentos) return { accion: 'fallar' };

  const esperaMs =
    kind === TipoDeErrorDelCorreo.RATE_LIMITED
      ? conJitter(ESPERA_POR_LIMITE_MS, azar)
      : esperaDeReintento(intentos, azar);

  if (expiraEn && ahora.getTime() + esperaMs >= expiraEn.getTime()) {
    return { accion: 'descartar', motivo: MotivoDeDescarte.EXPIRED };
  }
  return {
    accion: 'reintentar',
    esperaMs,
    cuenta: kind !== TipoDeErrorDelCorreo.RATE_LIMITED,
  };
}
