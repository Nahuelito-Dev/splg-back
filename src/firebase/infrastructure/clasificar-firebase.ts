import { clasificarPorOmision } from '../../observability/integraciones/clasificacion';
import type { ClasificacionDeError } from '../../observability/integraciones/integraciones';

function codigoDe(error: unknown): string {
  const codigo = (error as { code?: unknown } | null)?.code;
  return typeof codigo === 'string' ? codigo : '';
}

/** Códigos con los que Firebase dice que la credencial del proyecto no sirve. */
const CREDENCIAL_RECHAZADA = new Set([
  'app/invalid-credential',
  'auth/invalid-credential',
  'auth/insufficient-permission',
  'auth/project-not-found',
  'messaging/mismatched-credential',
  'messaging/third-party-auth-error',
  'messaging/invalid-apns-credentials',
]);

/** Códigos de falla del servicio: no es culpa del dato que se mandó. */
const FALLA_DEL_SERVICIO = new Set([
  'auth/internal-error',
  'auth/network-request-failed',
  'auth/too-many-requests',
  'messaging/internal-error',
  'messaging/server-unavailable',
  'messaging/unknown-error',
  'messaging/message-rate-exceeded',
  'messaging/device-message-rate-exceeded',
  'messaging/topics-message-rate-exceeded',
  'messaging/quota-exceeded',
]);

/** Códigos de la app (`app/*`) que son falla de red o del servicio. */
const PLAZO = new Set(['app/network-timeout']);

function clasificar(error: unknown, deNegocio: RegExp): ClasificacionDeError {
  const codigo = codigoDe(error);
  if (CREDENCIAL_RECHAZADA.has(codigo)) return 'rejected';
  if (PLAZO.has(codigo)) return 'timeout';
  if (FALLA_DEL_SERVICIO.has(codigo)) return 'error';
  if (deNegocio.test(codigo)) return 'business';
  return clasificarPorOmision(error);
}

/**
 * Firebase Authentication: un token de usuario vencido, revocado o mal armado,
 * un correo que ya existe o un usuario que no está son respuestas válidas del
 * servicio (el problema es del dato, no de la integración). Una falla del
 * servicio, de red o de credencial del proyecto sí cuenta.
 */
export function clasificarErrorDeFirebaseAuth(
  error: unknown,
): ClasificacionDeError {
  return clasificar(
    error,
    /^auth\/(id-token-expired|id-token-revoked|invalid-id-token|argument-error|user-not-found|email-already-exists|uid-already-exists|invalid-email|invalid-password|invalid-uid|invalid-phone-number|phone-number-already-exists|user-disabled|email-not-found|invalid-continue-uri|unauthorized-continue-uri|missing-continue-uri|invalid-dynamic-link-domain)$/,
  );
}

/**
 * FCM: un token de dispositivo vencido o no registrado, o un mensaje mal
 * armado, son respuestas válidas del servicio. Una falla de FCM, de red o una
 * credencial rechazada sí cuentan.
 */
export function clasificarErrorDeFcm(error: unknown): ClasificacionDeError {
  return clasificar(
    error,
    /^messaging\/(registration-token-not-registered|invalid-registration-token|invalid-argument|invalid-recipient|invalid-payload|invalid-data-payload-key|invalid-options|payload-size-limit-exceeded|invalid-package-name)$/,
  );
}
