import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, IsNull, type EntityManager } from 'typeorm';
import {
  CanalDeIngreso,
  SesionAuditService,
} from '../../audit/data/sesion-audit.service';
import { errorMessage } from '../../common/errors/error-message';
import { Customer } from '../../customer/entities/customer.entity';
import { Delivery } from '../../delivery/entities/delivery.entity';
import { FirebaseAuthPort } from '../../firebase/ports/firebase-auth.port';
import { UsersService } from '../../users/users.service';
import { RequestSource } from '../enum/request-source.enum';
import {
  MotivoDeCierreDeSesion,
  UserSession,
} from './entities/user-session.entity';

/** `last_seen_at` se mueve como mucho una vez cada tanto. */
export const LATIDO_DE_SESION_MS = 5 * 60_000;
/** Una sesión sin uso vence a los 30 días. */
export const VIGENCIA_DE_SESION_MS = 30 * 24 * 60 * 60_000;

/** De dónde viene el pedido: el dispositivo, la aplicación y la conexión. */
export interface OrigenDeLaSesion {
  clientSource: RequestSource;
  /** El `deviceId` del cliente; sin él, la sesión es una por usuario y origen. */
  deviceId?: string;
  ip: string | null;
  userAgent: string | null;
}

/** Quién abre o cierra la sesión: el usuario y lo que dice su token. */
export interface CuentaDeLaSesion {
  userId: string;
  email: string;
  /** `email_verified` del token de Firebase. */
  emailVerified: boolean;
  /** `auth_time` del token, en segundos desde epoch. */
  authTime?: number;
}

export interface ResultadoDeAbrir {
  sesion: UserSession;
  /** La sesión no existía (o estaba cerrada o vencida) y se creó ahora. */
  creada: boolean;
  /** Se asentó un `Ingreso`: sesión nueva o un inicio de sesión más reciente. */
  ingreso: boolean;
}

export interface ResultadoDeCerrar {
  closedSessions: number;
  pushTokenUnlinked: boolean;
  tokensRevoked: boolean;
}

/**
 * La sesión de un usuario en un dispositivo (`user_session`) y su rastro en la
 * auditoría de sesión.
 *
 * Una sola sesión abierta por dispositivo: `abrir` la crea la primera vez y
 * después la reusa. Reusarla no asienta otro `Ingreso`, salvo que el token sea
 * de un inicio de sesión más nuevo (`auth_time`): así las apps pueden llamar a
 * `session` en cada arranque sin llenar la auditoría, y cada ingreso real
 * queda asentado una vez.
 */
@Injectable()
export class SesionesService {
  private readonly logger = new Logger(SesionesService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly users: UsersService,
    private readonly auditoria: SesionAuditService,
    private readonly firebaseAuth: FirebaseAuthPort,
  ) {}

  async abrir(
    cuenta: CuentaDeLaSesion,
    origen: OrigenDeLaSesion,
    ahora: Date = new Date(),
  ): Promise<ResultadoDeAbrir> {
    const resultado = await this.dataSource.transaction((manager) =>
      this.crearOReusar(manager, cuenta, origen, ahora),
    );

    if (cuenta.emailVerified) {
      await this.users.marcarEmailVerificado(cuenta.userId);
    }
    if (resultado.ingreso) {
      await this.auditoria.registrarIngreso({
        ok: true,
        email: cuenta.email,
        canal: canalDe(origen.clientSource),
        origen: origen.clientSource,
        ip: origen.ip,
      });
    }
    return resultado;
  }

  /**
   * Cierra la sesión del dispositivo (o todas, con `revokeAll`), desvincula el
   * token de push si es el del dispositivo y asienta la `Salida`. Es
   * idempotente: sin sesión abierta no cierra ni asienta nada.
   *
   * Con `revokeAll` revoca además los refresh tokens en Firebase, después de
   * cerrar las sesiones: si Firebase no responde, las sesiones ya quedaron
   * cerradas y el 503 le dice al cliente que reintente.
   */
  async cerrar(
    cuenta: Pick<CuentaDeLaSesion, 'userId' | 'email'>,
    origen: OrigenDeLaSesion,
    opciones: { revokeAll?: boolean; notificationToken?: string } = {},
    ahora: Date = new Date(),
  ): Promise<ResultadoDeCerrar> {
    const revokeAll = opciones.revokeAll === true;
    const { cerradas, pushTokenUnlinked } = await this.dataSource.transaction(
      async (manager) => {
        const actualizado = await manager.update(
          UserSession,
          revokeAll
            ? { userId: cuenta.userId, closedAt: IsNull() }
            : {
                userId: cuenta.userId,
                clientSource: origen.clientSource,
                deviceId: origen.deviceId ?? '',
                closedAt: IsNull(),
              },
          {
            closedAt: ahora,
            closeReason: revokeAll
              ? MotivoDeCierreDeSesion.LOGOUT_ALL
              : MotivoDeCierreDeSesion.LOGOUT,
          },
        );
        return {
          cerradas: actualizado.affected ?? 0,
          pushTokenUnlinked: opciones.notificationToken
            ? await this.desvincularPush(
                manager,
                cuenta.userId,
                opciones.notificationToken,
              )
            : false,
        };
      },
    );

    if (cerradas > 0 || revokeAll) {
      await this.auditoria.registrarSalida({
        userId: cuenta.userId,
        email: cuenta.email,
        canal: canalDe(origen.clientSource),
        origen: origen.clientSource,
        ip: origen.ip,
        todosLosDispositivos: revokeAll,
      });
    }

    const tokensRevoked = revokeAll
      ? await this.revocarTokens(cuenta.userId)
      : false;
    return { closedSessions: cerradas, pushTokenUnlinked, tokensRevoked };
  }

  private async crearOReusar(
    manager: EntityManager,
    cuenta: CuentaDeLaSesion,
    origen: OrigenDeLaSesion,
    ahora: Date,
  ): Promise<ResultadoDeAbrir> {
    const sesiones = manager.getRepository(UserSession);
    const delDispositivo = {
      userId: cuenta.userId,
      clientSource: origen.clientSource,
      deviceId: origen.deviceId ?? '',
      closedAt: IsNull(),
    };
    const abierta = () =>
      sesiones.findOne({
        where: delDispositivo,
        lock: { mode: 'pessimistic_write' },
      });
    const authTime = cuenta.authTime ? new Date(cuenta.authTime * 1000) : null;

    let sesion = await abierta();
    if (sesion && sesion.expiresAt.getTime() <= ahora.getTime()) {
      sesion.closedAt = ahora;
      sesion.closeReason = MotivoDeCierreDeSesion.EXPIRED;
      await sesiones.save(sesion);
      sesion = null;
    }

    if (!sesion) {
      // `ON CONFLICT DO NOTHING`: si otro pedido del mismo dispositivo la creó
      // recién, el índice único parcial frena el duplicado y se reusa la suya.
      const alta = await sesiones
        .createQueryBuilder()
        .insert()
        .values({
          userId: cuenta.userId,
          clientSource: origen.clientSource,
          deviceId: origen.deviceId ?? '',
          createdAt: ahora,
          lastSeenAt: ahora,
          expiresAt: new Date(ahora.getTime() + VIGENCIA_DE_SESION_MS),
          authTime,
          closedAt: null,
          closeReason: null,
          ip: origen.ip?.slice(0, 45) ?? null,
          userAgent: origen.userAgent?.slice(0, 255) ?? null,
        })
        .orIgnore()
        .returning('session_id')
        .execute();
      const [fila] = alta.raw as Array<{ session_id: string }>;
      if (fila) {
        const creada = await sesiones.findOneByOrFail({
          sessionId: fila.session_id,
        });
        return { sesion: creada, creada: true, ingreso: true };
      }
      sesion = await abierta();
      if (!sesion) {
        throw new Error('La sesión del dispositivo no se pudo crear ni leer');
      }
    }

    const otroInicio =
      authTime !== null &&
      (sesion.authTime === null ||
        authTime.getTime() > sesion.authTime.getTime());
    const latido =
      ahora.getTime() - sesion.lastSeenAt.getTime() >= LATIDO_DE_SESION_MS;
    if (otroInicio || latido) {
      if (otroInicio) sesion.authTime = authTime;
      sesion.lastSeenAt = ahora;
      sesion.expiresAt = new Date(ahora.getTime() + VIGENCIA_DE_SESION_MS);
      sesion.ip = origen.ip?.slice(0, 45) ?? null;
      sesion.userAgent = origen.userAgent?.slice(0, 255) ?? null;
      await sesiones.save(sesion);
    }
    return { sesion, creada: false, ingreso: otroInicio };
  }

  /**
   * Borra el token de push de la cuenta sólo si es el que manda el
   * dispositivo: el de otro teléfono de la misma persona no se toca.
   */
  private async desvincularPush(
    manager: EntityManager,
    userId: string,
    token: string,
  ): Promise<boolean> {
    const cliente = await manager.update(
      Customer,
      { userId, notificationToken: token },
      { notificationToken: null },
    );
    const chofer = await manager.update(
      Delivery,
      { userId, notificationToken: token },
      { notificationToken: () => 'NULL' },
    );
    return (cliente.affected ?? 0) + (chofer.affected ?? 0) > 0;
  }

  private async revocarTokens(userId: string): Promise<boolean> {
    const usuario = await this.users.findById(userId);
    if (!usuario?.firebaseUid) return false;
    try {
      await this.firebaseAuth.revokeRefreshTokens(usuario.firebaseUid);
      return true;
    } catch (error) {
      this.logger.error(
        `No se pudieron revocar los tokens de ${userId}: ${errorMessage(error)}`,
      );
      throw new ServiceUnavailableException(
        'Cerramos tus sesiones, pero no pudimos revocar el acceso en los otros dispositivos: probá de nuevo en unos minutos',
      );
    }
  }
}

function canalDe(origen: RequestSource): CanalDeIngreso {
  return origen === RequestSource.ADMIN_PANEL ? 'panel' : 'app';
}
