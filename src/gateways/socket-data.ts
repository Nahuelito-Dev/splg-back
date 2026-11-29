import type { Socket } from 'socket.io';
import type { IdentidadDeSocket } from './socket-identity.service';
import type { TokenDecodificado } from '../auth/auth.service';

/**
 * Lo que SPLG guarda en cada conexión, en `socket.data`: el lugar que socket.io
 * reserva para esto y que se puede tipar, en vez de colgarle propiedades
 * sueltas al socket.
 */
export interface DatosDeSocket {
  /** Identidad resuelta en el handshake (clientes y choferes). */
  identidad?: IdentidadDeSocket;
  /** Token verificado de un admin del panel. */
  admin?: TokenDecodificado;
  /** Chofer que hay que sacar del radar GEO al desconectarse. */
  choferId?: string;
  /** Último «escribiendo…» que mandó el panel (ms), para no reenviar más de uno cada 3 s. */
  ultimoEscribiendo?: number;
}

// Los mapas de eventos por defecto de socket.io, sacados del propio tipo: el
// paquete no los exporta por su punto de entrada.
type EventosPorDefecto = Socket extends Socket<infer E> ? E : never;

export type SocketDeSplg = Socket<
  EventosPorDefecto,
  EventosPorDefecto,
  EventosPorDefecto,
  DatosDeSocket
>;

/**
 * Sala personal de cada conexión, en los tres namespaces: por acá se le cortan
 * todas las conexiones a un usuario bloqueado o dado de baja, también las que
 * atiende otra instancia del back (adapter de Redis).
 */
export function salaDeUsuario(userId: string): string {
  return `usuario:${userId}`;
}

/**
 * Sala de la empresa del chofer en el namespace de choferes (en el del panel
 * cumple ese papel `admins:<id>`): por acá se cortan sus conexiones cuando la
 * plataforma suspende la empresa (también las de otra instancia, por el adapter).
 */
export function salaDeEmpresa(distributorId: string): string {
  return `empresa:${distributorId}`;
}

/**
 * Sala de una sesión (`user_session`), en los tres namespaces: por acá se cortan
 * las conexiones de una sesión que reemplazó otro ingreso (también las de otra
 * instancia, por el adapter de Redis).
 */
export function salaDeSesion(sessionId: string): string {
  return `sesion:${sessionId.toLowerCase()}`;
}

/**
 * El `sessionId` del handshake: en `auth.sessionId` o en el encabezado
 * `X-Session-Id` (lo mismo que manda el cliente en HTTP). `undefined` si no
 * viene; cualquier otro valor se devuelve tal cual para que lo valide
 * `ControlDeSesionService`.
 */
export function sesionDelHandshake(client: SocketDeSplg): unknown {
  const auth: unknown = client.handshake.auth;
  if (
    typeof auth === 'object' &&
    auth !== null &&
    'sessionId' in auth &&
    auth.sessionId !== undefined &&
    auth.sessionId !== null &&
    auth.sessionId !== ''
  ) {
    return auth.sessionId;
  }
  const encabezado = client.handshake.headers['x-session-id'];
  return encabezado === '' ? undefined : encabezado;
}

/** El token del handshake: en `auth.token` o en la cabecera Authorization. */
export function tokenDelHandshake(client: SocketDeSplg): string | null {
  const auth: unknown = client.handshake.auth;
  if (typeof auth === 'object' && auth !== null && 'token' in auth) {
    if (typeof auth.token === 'string' && auth.token) return auth.token;
  }
  const [, token] = client.handshake.headers.authorization?.split(' ') ?? [];
  return token || null;
}

/** Aviso antes de cortar un handshake rechazado: por qué no entró. */
export const EVENTO_ACCESO_RECHAZADO = 'server:auth-rejected';

/**
 * Le dice al cliente por qué se le corta la conexión, con el mismo `code` que
 * el 401 de la API (`TOKEN_EXPIRED`, `ACCOUNT_BLOCKED`,
 * `INVALID_CLIENT_SOURCE_ROLE`…). Cortar la conexión sigue siendo cosa del
 * gateway.
 */
export function avisarRechazo(
  client: SocketDeSplg,
  code: string,
  message: string,
): void {
  client.emit(EVENTO_ACCESO_RECHAZADO, { code, message });
}
