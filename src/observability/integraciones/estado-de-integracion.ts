import {
  TOPES_DE_DEMORA_MS,
  UMBRAL_P95_MS,
  type Integracion,
} from './integraciones';

/** El estado de una integración (DISENO-OBSERVABILIDAD §7.3). */
export const ESTADOS_DE_INTEGRACION = [
  'ok',
  'degraded',
  'down',
  'unknown',
  'not_configured',
] as const;
export type EstadoDeIntegracion = (typeof ESTADOS_DE_INTEGRACION)[number];

/** La ventana sobre la que se mide el estado. */
export const VENTANA_DEL_ESTADO_MIN = 15;
/** Tasa de error desde la cual la integración está caída, y llamadas mínimas para decirlo. */
export const TASA_DE_CAIDA = 0.5;
export const LLAMADAS_PARA_CAIDA = 5;
/** Tasa de error desde la cual está degradada. */
export const TASA_DE_DEGRADACION = 0.1;

export interface MedicionDeIntegracion {
  /** `false` si falta la configuración (sin clave, o un adaptador falso). */
  configurada: boolean;
  /** Llamadas de la ventana que cuentan para la tasa (sin las credenciales rechazadas de una empresa). */
  llamadas: number;
  /** Llamadas que fallaron: error, plazo vencido y credencial rechazada de la plataforma. */
  fallas: number;
  /** Llamadas de la ventana, todas. Sin ninguna (ni sondeo) el estado es `unknown`. */
  llamadasTotales: number;
  fallbacks: number;
  /** `null` sin llamadas. */
  p95Ms: number | null;
  /** `true` si el último sondeo falló, `false` si salió bien, `null` si no hubo. */
  ultimoSondeoFallo: boolean | null;
}

export function tasaDeError(llamadas: number, fallas: number): number {
  return llamadas > 0 ? fallas / llamadas : 0;
}

/**
 * La regla de §7.3, en el orden del diseño: `not_configured` si falta la
 * configuración; `unknown` sin llamadas ni sondeo; `down` si el último sondeo
 * falló o la tasa de error llega al 50 % con al menos 5 llamadas; `degraded`
 * con 10 % de error, un p95 sobre el umbral o algún fallback; si no, `ok`.
 */
export function estadoDeLaIntegracion(
  integracion: Integracion,
  m: MedicionDeIntegracion,
): EstadoDeIntegracion {
  if (!m.configurada) return 'not_configured';
  if (m.llamadasTotales === 0 && m.ultimoSondeoFallo === null) return 'unknown';
  const tasa = tasaDeError(m.llamadas, m.fallas);
  if (
    m.ultimoSondeoFallo === true ||
    (tasa >= TASA_DE_CAIDA && m.llamadas >= LLAMADAS_PARA_CAIDA)
  ) {
    return 'down';
  }
  if (
    tasa >= TASA_DE_DEGRADACION ||
    m.fallbacks > 0 ||
    (m.p95Ms !== null && m.p95Ms > UMBRAL_P95_MS[integracion])
  ) {
    return 'degraded';
  }
  return 'ok';
}

/**
 * El p95 aproximado con el histograma fijo (`lat_le_100` … `lat_gt_3000`): el
 * tope del primer balde que junta el 95 % de las llamadas; en el último, el
 * máximo observado. `null` sin llamadas.
 */
export function p95Aproximado(
  balde: readonly [number, number, number, number, number],
  maximoMs: number,
): number | null {
  const total = balde.reduce((a, n) => a + n, 0);
  if (total === 0) return null;
  const objetivo = Math.ceil(total * 0.95);
  let acumulado = 0;
  for (let i = 0; i < balde.length; i++) {
    acumulado += balde[i];
    if (acumulado >= objetivo) {
      return i < TOPES_DE_DEMORA_MS.length ? TOPES_DE_DEMORA_MS[i] : maximoMs;
    }
  }
  return maximoMs;
}
