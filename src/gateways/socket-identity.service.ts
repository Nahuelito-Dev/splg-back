import { HttpException, Injectable, Logger } from '@nestjs/common';
import {
  AuthService,
  MENSAJE_TOKEN_INVALIDO,
  type TokenDecodificado,
} from '../auth/auth.service';
import { IdentidadDeSesionService } from '../auth/identidad/identidad-de-sesion.service';
import { CODIGOS_DE_ERROR } from '../common/errors/con-codigo';
import { User } from '../users/entities/user.entity';
import { RoleType } from '../common/constants/role-type.enum';
import { errorMessage } from '../common/errors/error-message';
import {
  avisarRechazo,
  salaDeSesion,
  sesionDelHandshake,
  SocketDeSplg,
  tokenDelHandshake,
} from './socket-data';
import { ControlDeSesionService } from '../auth/sesion/control-de-sesion.service';
import { MENSAJES_DE_SESION } from '../auth/sesion/codigos-de-sesion';
import { RequestSource } from '../auth/enum/request-source.enum';
import { AccesoDeLaEmpresa } from '../platform/access/acceso-de-la-empresa.service';
import { MENSAJE_EMPRESA_SUSPENDIDA } from '../platform/access/errores';

/** Quién es, de verdad, el que está del otro lado del socket. */
export interface IdentidadDeSocket {
  userId: string;
  email: string;
  role: RoleType;
  /**
   * Distribuidora del perfil (admin/delivery), `null` para `customer` y para
   * `super_admin` (no tiene una sola: ve todas). La usa `AdminGateway` para
   * unir al admin a la sala de SU distribuidora (aislamiento H-77..H-84
   * también en tiempo real).
   */
  distributorId: string | null;
  /**
   * Cuándo vence el token del handshake (ms desde epoch). Vencido, la conexión
   * se corta (`SocketSesionesService`) y el cliente vuelve con uno nuevo: así
   * la identidad se vuelve a resolver contra la base al menos una vez por hora.
   */
  expiraEn: number | null;
  /**
   * La sesión (`user_session`) del handshake, ya validada, o `null` si el
   * cliente no la mandó (y su aplicación no la exige). El socket queda en su
   * sala (`salaDeSesion`) para cortarlo si otro ingreso la reemplaza.
   */
  sessionId: string | null;
}

/** La aplicación de cada rol, para la sesión única (el socket no manda `X-Client-Source`). */
const APLICACION_DEL_ROL: Partial<Record<RoleType, RequestSource>> = {
  [RoleType.ADMIN]: RequestSource.ADMIN_PANEL,
  [RoleType.SUPER_ADMIN]: RequestSource.ADMIN_PANEL,
  [RoleType.CUSTOMER]: RequestSource.CUSTOMER_APP,
  [RoleType.DELIVERY]: RequestSource.DELIVERY_APP,
};

/**
 * Resuelve la identidad REAL de una conexión de socket a partir de su token, y
 * la deja guardada en el propio socket.
 *
 * Existe porque el token de Firebase trae el `uid` y el email, pero NO el
 * `user_id` interno, que es con lo que se arman las salas de tiempo real. Sin
 * este paso, los gateways no tienen más remedio que creerle al identificador
 * que manda el cliente en el cuerpo del mensaje — y ahí cualquiera se mete en
 * la sala de otro y le sigue la entrega en vivo.
 *
 * Se resuelve UNA vez por conexión, en el handshake, y no en cada mensaje.
 */
@Injectable()
export class SocketIdentityService {
  private readonly logger = new Logger(SocketIdentityService.name);

  constructor(
    private readonly authService: AuthService,
    private readonly identidad: IdentidadDeSesionService,
    private readonly acceso: AccesoDeLaEmpresa,
    private readonly sesiones: ControlDeSesionService,
  ) {}

  /**
   * Valida el token del handshake, resuelve el usuario interno y lo guarda en
   * el socket. Devuelve `null` si no hay token, si no es válido o si no
   * corresponde a ningún usuario activo (por `firebase_uid`, con el respaldo
   * por correo verificado: la misma regla que el `AuthGuard`): el gateway corta
   * la conexión. Antes le avisa al cliente el motivo (`server:auth-rejected`).
   */
  async identificar(client: SocketDeSplg): Promise<IdentidadDeSocket | null> {
    const token = tokenDelHandshake(client);

    if (!token) {
      avisarRechazo(
        client,
        CODIGOS_DE_ERROR.MISSING_TOKEN,
        'Falta el token de acceso',
      );
      return null;
    }

    let decoded: TokenDecodificado;
    try {
      decoded = await this.authService.decodeToken(token);
    } catch (error) {
      this.logger.warn(`Token de socket inválido: ${errorMessage(error)}`);
      const rechazo = rechazoDelToken(error);
      avisarRechazo(client, rechazo.code, rechazo.message);
      return null;
    }
    const { email, exp } = decoded;

    if (!email) {
      avisarRechazo(
        client,
        CODIGOS_DE_ERROR.TOKEN_INVALID,
        MENSAJE_TOKEN_INVALIDO,
      );
      return null;
    }

    // Perfil liviano: sólo el rol (+ delivery/admins, para resolver la
    // distribuidora del staff).
    const user = await this.identidad.resolver(decoded, 'liviano');

    if (!user) {
      this.logger.warn(`Socket con un token sin usuario: ${email}`);
      avisarRechazo(
        client,
        CODIGOS_DE_ERROR.USER_NOT_FOUND,
        'Usuario inexistente o sin un rol válido para esta aplicación',
      );
      return null;
    }

    if (user.blocked) {
      this.logger.warn(`Socket de un usuario bloqueado: ${email}`);
      avisarRechazo(
        client,
        CODIGOS_DE_ERROR.ACCOUNT_BLOCKED,
        'La cuenta está bloqueada. Comuníquese con la distribuidora.',
      );
      return null;
    }

    const role = user.role?.type as RoleType;

    // Sesión única, la misma regla que el `AuthGuard`: la sesión del handshake
    // tiene que estar abierta y ser de esta cuenta y de la aplicación de su rol
    // (en el panel, obligatoria con `SESION_UNICA_PANEL`). Un usuario sin rol
    // lo rechaza después el gateway.
    const aplicacion = APLICACION_DEL_ROL[role];
    const sesion = sesionDelHandshake(client);
    if (aplicacion) {
      const rechazo = await this.sesiones.evaluar(
        sesion,
        user.userId,
        aplicacion,
      );
      if (rechazo) {
        this.logger.warn(
          `Socket con la sesión rechazada (${rechazo}): ${email}`,
        );
        avisarRechazo(client, rechazo, MENSAJES_DE_SESION[rechazo]);
        return null;
      }
    }
    const sessionId =
      aplicacion && typeof sesion === 'string' ? sesion.toLowerCase() : null;

    const identidad: IdentidadDeSocket = {
      userId: user.userId,
      email: user.email ?? email,
      // Un usuario sin rol no puede operar: el gateway lo rechaza por rol.
      role,
      distributorId: this.resolverDistribuidora(user, role),
      expiraEn: exp ? exp * 1000 : null,
      sessionId,
    };

    // El personal de una empresa suspendida no entra (misma regla que el 403
    // `COMPANY_SUSPENDED` de HTTP): si no, reconectaría apenas se le corta.
    if (
      identidad.distributorId &&
      (await this.acceso.vigente(identidad.distributorId)).nivel === 'blocked'
    ) {
      this.logger.warn(
        `Socket del personal de una empresa suspendida: ${identidad.userId}`,
      );
      avisarRechazo(
        client,
        CODIGOS_DE_ERROR.COMPANY_SUSPENDED,
        MENSAJE_EMPRESA_SUSPENDIDA,
      );
      return null;
    }

    if (sessionId) await client.join(salaDeSesion(sessionId));
    client.data.identidad = identidad;
    return identidad;
  }

  /**
   * La identidad del socket, resolviéndola si el handshake todavía no terminó.
   *
   * Hace falta porque `handleConnection` es asíncrono (consulta la base) y
   * socket.io **no espera** a que termine antes de entregar los mensajes: las
   * apps emiten su `join` apenas conectan, así que ese primer mensaje suele
   * llegar antes de que la identidad esté guardada. Leer sólo lo cacheado
   * dejaba al cliente afuera de su propia sala de forma intermitente.
   *
   * La resolución se cachea en el socket, así que esto consulta la base una
   * sola vez por conexión, no una vez por mensaje.
   */
  async obtener(client: SocketDeSplg): Promise<IdentidadDeSocket | null> {
    return client.data.identidad ?? (await this.identificar(client));
  }

  /**
   * Misma regla que `AuthGuard.resolveDistributor` en HTTP: el staff
   * (admin/delivery) se deriva de SU perfil, nunca de lo que mande el
   * cliente. `customer` y `super_admin` no tienen una sola (el socket no
   * soporta "ver como", a diferencia del header `X-Distributor` en HTTP) →
   * `null`.
   */
  private resolverDistribuidora(user: User, role: RoleType): string | null {
    if (role === RoleType.DELIVERY) {
      return user.delivery?.distributorId ?? null;
    }
    if (role === RoleType.ADMIN) {
      return user.admins?.[0]?.distributorId ?? null;
    }
    return null;
  }
}

/** El código y el texto de un token rechazado (los de `AuthService.decodeToken`). */
function rechazoDelToken(error: unknown): { code: string; message: string } {
  if (error instanceof HttpException) {
    const cuerpo = error.getResponse();
    if (
      typeof cuerpo === 'object' &&
      'authCode' in cuerpo &&
      typeof cuerpo.authCode === 'string'
    ) {
      return { code: cuerpo.authCode, message: error.message };
    }
  }
  return {
    code: CODIGOS_DE_ERROR.TOKEN_INVALID,
    message: MENSAJE_TOKEN_INVALIDO,
  };
}
