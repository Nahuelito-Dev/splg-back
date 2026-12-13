/** Estado de un correo en la cola. «En curso» no existe: es `locked_until` en el futuro. */
export enum EstadoDelCorreo {
  PENDING = 'pending',
  SENT = 'sent',
  /** Definitivo: se agotaron los intentos o el error es permanente. */
  FAILED = 'failed',
  DISCARDED = 'discarded',
}

/** Por qué falló un envío; decide si conviene reintentar. */
export enum TipoDeErrorDelCorreo {
  RATE_LIMITED = 'rate_limited',
  PROVIDER_DOWN = 'provider_down',
  TIMEOUT = 'timeout',
  INVALID_RECIPIENT = 'invalid_recipient',
  REJECTED = 'rejected',
  CONFIG = 'config',
  RENDER = 'render',
  UNKNOWN = 'unknown',
}

export enum MotivoDeDescarte {
  EXPIRED = 'expired',
  MANUAL = 'manual',
  NOT_CONFIGURED = 'not_configured',
  SUPERSEDED = 'superseded',
}

/** Un intento de envío, tal como queda en `attempt_log`. */
export interface IntentoDeEnvio {
  at: string;
  kind: TipoDeErrorDelCorreo | 'ok';
  error: string | null;
  ms: number;
}

/** Cuántos intentos se guardan en `attempt_log`. */
export const MAX_INTENTOS_GUARDADOS = 10;

/** Los errores que reintentarlos no arregla. */
export const ERRORES_PERMANENTES: ReadonlySet<TipoDeErrorDelCorreo> = new Set([
  TipoDeErrorDelCorreo.INVALID_RECIPIENT,
  TipoDeErrorDelCorreo.REJECTED,
  TipoDeErrorDelCorreo.RENDER,
]);
