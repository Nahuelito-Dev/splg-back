import { clasificarPorOmision } from '../../observability/integraciones/clasificacion';
import type { ClasificacionDeError } from '../../observability/integraciones/integraciones';
import { TipoDeErrorDelCorreo } from '../outbox/domain/email-outbox';
import { ErrorDeTransporte } from '../ports/email-transport.port';

/**
 * Lo que devuelve Resend cuando rechaza un envío. El SDK 6.1.2 sólo tipa `name`
 * y `message`, pero el cuerpo de la respuesta trae también `statusCode`.
 */
export interface ErrorDeResend {
  name?: string;
  message?: string;
  statusCode?: number;
}

/** `code` del error cuando Resend ya aceptó un envío con esa clave de idempotencia. */
export const CODIGO_YA_ACEPTADO = 'already_accepted';

const MENSAJE_DE_DESTINO = /\bto\b|recipient|destinat|email address/i;
const MENSAJE_DE_CONFIGURACION =
  /testing emails|verify (a |your )?domain|domain is not verified|from address|api key/i;

/**
 * Qué clase de falla es, a partir de `name` y `statusCode` de Resend. Una falla
 * que no se reconoce queda `unknown` (se reintenta): mejor un reintento de más
 * que un correo perdido.
 */
export function clasificarErrorDeResend(
  error: ErrorDeResend,
): ErrorDeTransporte {
  const nombre = error.name ?? '';
  const status = typeof error.statusCode === 'number' ? error.statusCode : null;
  const mensaje = error.message?.trim() || 'Error del proveedor de correo';
  const con = (kind: TipoDeErrorDelCorreo) =>
    new ErrorDeTransporte(kind, mensaje, status);

  if (nombre === 'rate_limit_exceeded' || status === 429) {
    return con(TipoDeErrorDelCorreo.RATE_LIMITED);
  }
  if (
    nombre === 'missing_api_key' ||
    nombre === 'invalid_api_key' ||
    nombre === 'invalid_from_address' ||
    status === 401
  ) {
    return con(TipoDeErrorDelCorreo.CONFIG);
  }
  if (
    nombre === 'validation_error' ||
    nombre === 'invalid_parameter' ||
    nombre === 'missing_required_field' ||
    status === 422 ||
    status === 403
  ) {
    if (MENSAJE_DE_CONFIGURACION.test(mensaje)) {
      return con(TipoDeErrorDelCorreo.CONFIG);
    }
    return con(
      MENSAJE_DE_DESTINO.test(mensaje)
        ? TipoDeErrorDelCorreo.INVALID_RECIPIENT
        : TipoDeErrorDelCorreo.REJECTED,
    );
  }
  if (nombre === 'invalid_idempotent_request') {
    // La misma clave con otro contenido: el envío anterior ya fue aceptado.
    return new ErrorDeTransporte(
      TipoDeErrorDelCorreo.UNKNOWN,
      mensaje,
      status,
      CODIGO_YA_ACEPTADO,
    );
  }
  if (nombre === 'invalid_idempotency_key') {
    return con(TipoDeErrorDelCorreo.REJECTED);
  }
  if (nombre === 'concurrent_idempotent_requests') {
    // Otro envío con la misma clave sigue en curso: se vuelve a intentar.
    return con(TipoDeErrorDelCorreo.PROVIDER_DOWN);
  }
  if (
    nombre === 'application_error' ||
    nombre === 'internal_server_error' ||
    (status !== null && status >= 500)
  ) {
    return con(TipoDeErrorDelCorreo.PROVIDER_DOWN);
  }
  return con(TipoDeErrorDelCorreo.UNKNOWN);
}

/**
 * Qué cuenta como falla de la integración con Resend (DISENO-OBSERVABILIDAD
 * §7.3). Un correo inválido, rechazado o que no se pudo armar, y un envío que
 * Resend ya había aceptado, son respuestas válidas: el problema es del correo.
 * La configuración (clave, dominio sin verificar) es la credencial rechazada.
 */
export function clasificarErrorDeTransporte(
  error: unknown,
): ClasificacionDeError {
  if (!(error instanceof ErrorDeTransporte)) return clasificarPorOmision(error);
  if (error.code === CODIGO_YA_ACEPTADO) return 'business';
  switch (error.kind) {
    case TipoDeErrorDelCorreo.INVALID_RECIPIENT:
    case TipoDeErrorDelCorreo.REJECTED:
    case TipoDeErrorDelCorreo.RENDER:
      return 'business';
    case TipoDeErrorDelCorreo.CONFIG:
      return 'rejected';
    case TipoDeErrorDelCorreo.TIMEOUT:
      return 'timeout';
    default:
      return 'error';
  }
}
