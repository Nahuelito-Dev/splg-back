/** Encabezado con el `sessionId` que devolvió `POST /v3/auth/session`. */
export const ENCABEZADO_DE_SESION = 'x-session-id';

/** Evento de socket con el que se le avisa a la sesión vieja que la reemplazaron. */
export const EVENTO_SESION_REEMPLAZADA_SOCKET = 'session:replaced';
/** Evento de socket de una sesión cerrada por otro motivo (lo ve la revisión periódica). */
export const EVENTO_SESION_CERRADA_SOCKET = 'session:closed';

/**
 * Los rechazos de la sesión única (401 en HTTP, `server:auth-rejected` en el
 * handshake de los sockets). El panel y las apps deciden por el `code`.
 */
export const CODIGOS_DE_SESION = {
  /** La aplicación exige la sesión y el pedido no trae `X-Session-Id`. */
  SESSION_REQUIRED: 'SESSION_REQUIRED',
  /** La sesión se cerró porque la cuenta ingresó en otro navegador o dispositivo. */
  SESSION_REPLACED: 'SESSION_REPLACED',
  /** La sesión se cerró por otro motivo (salida, vencimiento, bloqueo, baja…). */
  SESSION_CLOSED: 'SESSION_CLOSED',
  /** La sesión no existe, no es de esta cuenta o no es de esta aplicación. */
  SESSION_INVALID: 'SESSION_INVALID',
  /** 503: no se pudo asegurar el cierre en la caché; no se aplicó, se reintenta. */
  SESSION_CACHE_UNAVAILABLE: 'SESSION_CACHE_UNAVAILABLE',
} as const;

/** Los códigos de rechazo de una sesión (los 401). */
export type CodigoDeSesion = Exclude<
  (typeof CODIGOS_DE_SESION)[keyof typeof CODIGOS_DE_SESION],
  'SESSION_CACHE_UNAVAILABLE'
>;

export const MENSAJES_DE_SESION: Record<CodigoDeSesion, string> = {
  SESSION_REQUIRED: 'Falta la sesión: volvé a iniciar sesión',
  SESSION_REPLACED:
    'Tu sesión se abrió en otro lugar: volvé a iniciar sesión para seguir acá',
  SESSION_CLOSED: 'Tu sesión se cerró: volvé a iniciar sesión',
  SESSION_INVALID: 'La sesión no es válida: volvé a iniciar sesión',
};
