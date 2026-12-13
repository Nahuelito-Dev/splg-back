import {
  clasificarPorOmision,
  estadoHttpDe,
} from '../../observability/integraciones/clasificacion';
import type { ClasificacionDeError } from '../../observability/integraciones/integraciones';

/** Un 4xx que no habla de la salud del servicio ni de la credencial: el pedido o el objeto son el problema. */
const NO_ES_DE_NEGOCIO = new Set([401, 403, 408, 425, 429]);

/**
 * Qué cuenta como falla de la integración con Mercado Pago (DISENO-OBSERVABILIDAD
 * §7.3). Un pago que no existe (404), un pedido inválido (400/422) o una
 * devolución que no corresponde (409) son respuestas válidas del proveedor: el
 * problema es del dato. Un 401 o 403 es la credencial rechazada; un plazo
 * vencido, un 429 o un 5xx son fallas del servicio.
 */
export function clasificarErrorDeMercadoPago(
  error: unknown,
): ClasificacionDeError {
  const clase = clasificarPorOmision(error);
  if (clase !== 'error') return clase;
  const estado = estadoHttpDe(error);
  if (
    estado !== null &&
    estado >= 400 &&
    estado < 500 &&
    !NO_ES_DE_NEGOCIO.has(estado)
  ) {
    return 'business';
  }
  return 'error';
}
