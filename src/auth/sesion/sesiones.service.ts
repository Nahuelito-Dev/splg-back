import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  DataSource,
  In,
  IsNull,
  Not,
  type EntityManager,
  type FindOptionsWhere,
} from 'typeorm';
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
import { CODIGOS_DE_SESION } from './codigos-de-sesion';
import {
  ControlDeSesionService,
  rechazoDeSesion,
  type SesionCerrada,
} from './control-de-sesion.service';
import {
  MotivoDeCierreDeSesion,
  UserSession,
} from './entities/user-session.entity';
import {
  EVENTO_SESIONES_REEMPLAZADAS,
  SesionesReemplazadasEvent,
} from './sesion-reemplazada.event';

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
  /** Las otras sesiones abiertas de la cuenta que este ingreso cerró (`replaced`). */
  reemplazadas: SesionCerrada[];
}

/** Lo que hace la transacción de `abrir`, antes de los efectos de después del commit. */
interface AperturaEnLaBase extends ResultadoDeAbrir {
  /** La sesión del dispositivo que se encontró vencida y se cerró. */
  vencida: SesionCerrada | null;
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
 *
 * Sesión única: `abrir` cierra además las otras sesiones abiertas de la cuenta
 * (`replaced`), con un lock por usuario, así que dos ingresos a la vez desde
 * dispositivos distintos dejan una sola abierta (la del último en tomar el
 * lock). Después del commit marca las cerradas en la caché de
 * `ControlDeSesionService`, asienta una `Salida` por cada una y avisa a los
 * sockets (`SesionesReemplazadasEvent`).
 */
@Injectable()
export class SesionesService {
  private readonly logger = new Logger(SesionesService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly users: UsersService,
    private readonly auditoria: SesionAuditService,
    private readonly firebaseAuth: FirebaseAuthPort,
    private readonly control: ControlDeSesionService,
    private readonly events: EventEmitter2,
  ) {}

  async abrir(
    cuenta: CuentaDeLaSesion,
    origen: OrigenDeLaSesion,
    ahora: Date = new Date(),
  ): Promise<ResultadoDeAbrir> {
    const { vencida, ...resultado } = await this.dataSource.transaction(
      (manager) => this.crearOReusar(manager, cuenta, origen, ahora),
    );

    if (vencida) {
      await this.control.marcarCerradas(
        [vencida],
        MotivoDeCierreDeSesion.EXPIRED,
      );
    }
    if (resultado.reemplazadas.length > 0) {
      await this.control.marcarCerradas(
        resultado.reemplazadas,
        MotivoDeCierreDeSesion.REPLACED,
      );
      this.events.emit(
        EVENTO_SESIONES_REEMPLAZADAS,
        new SesionesReemplazadasEvent(
          cuenta.userId,
          resultado.reemplazadas.map((r) => r.sessionId),
        ),
      );
    }

    if (cuenta.emailVerified) {
      await this.users.marcarEmailVerificado(cuenta.userId);
    }
    for (const reemplazada of resultado.reemplazadas) {
      await this.auditoria.registrarSalida({
        userId: cuenta.userId,
        email: cuenta.email,
        canal: canalDe(reemplazada.clientSource),
        origen: reemplazada.clientSource,
        ip: origen.ip,
        todosLosDispositivos: false,
        motivo: MotivoDeCierreDeSesion.REPLACED,
      });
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
    const motivo = revokeAll
      ? MotivoDeCierreDeSesion.LOGOUT_ALL
      : MotivoDeCierreDeSesion.LOGOUT;
    const { cerradas, pushTokenUnlinked } = await this.dataSource.transaction(
      async (manager) => {
        // El mismo lock que `abrir`: un «salir de todos» y un ingreso a la vez
        // se ordenan (ver `exigirIngresoNuevo` para el que llega después).
        await bloquearCuenta(manager, cuenta.userId);
        const cerradas = await cerrarDonde(
          manager,
          revokeAll
            ? { userId: cuenta.userId, closedAt: IsNull() }
            : {
                userId: cuenta.userId,
                clientSource: origen.clientSource,
                deviceId: origen.deviceId ?? '',
                closedAt: IsNull(),
              },
          motivo,
          ahora,
          (s) => this.control.marcarPendientes(s),
        );
        if (revokeAll && cerradas.length === 0) {
          await dejarConstanciaDeCorte(manager, cuenta.userId, origen, ahora);
        }
        return {
          cerradas,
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
    await this.control.marcarCerradas(cerradas, motivo);

    if (cerradas.length > 0 || revokeAll) {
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
    return {
      closedSessions: cerradas.length,
      pushTokenUnlinked,
      tokensRevoked,
    };
  }

  private async crearOReusar(
    manager: EntityManager,
    cuenta: CuentaDeLaSesion,
    origen: OrigenDeLaSesion,
    ahora: Date,
  ): Promise<AperturaEnLaBase> {
    // Lock por usuario: dos ingresos a la vez de la misma cuenta (desde
    // dispositivos distintos, que no chocan en el índice único) se ordenan, y
    // el segundo ve la sesión del primero para cerrarla. Lo comparte `cerrar`.
    await bloquearCuenta(manager, cuenta.userId);

    const sesiones = manager.getRepository(UserSession);
    // Las abiertas de la cuenta, bloqueadas en el mismo orden que cualquier
    // otro cierre (`cerrarDonde`), antes de tomar la del dispositivo.
    await sesiones.find({
      where: { userId: cuenta.userId, closedAt: IsNull() },
      order: { sessionId: 'ASC' },
      lock: { mode: 'pessimistic_write' },
    });
    const deviceId = origen.deviceId ?? '';
    const delDispositivo = {
      userId: cuenta.userId,
      clientSource: origen.clientSource,
      deviceId,
      closedAt: IsNull(),
    };
    const abierta = () =>
      sesiones.findOne({
        where: delDispositivo,
        lock: { mode: 'pessimistic_write' },
      });
    const authTime = cuenta.authTime ? new Date(cuenta.authTime * 1000) : null;

    let vencida: SesionCerrada | null = null;
    let sesion = await abierta();
    if (sesion && sesion.expiresAt.getTime() <= ahora.getTime()) {
      await this.control.marcarPendientes([
        {
          sessionId: sesion.sessionId,
          userId: sesion.userId,
          clientSource: sesion.clientSource,
        },
      ]);
      sesion.closedAt = ahora;
      sesion.closeReason = MotivoDeCierreDeSesion.EXPIRED;
      await sesiones.save(sesion);
      vencida = {
        sessionId: sesion.sessionId,
        userId: sesion.userId,
        clientSource: sesion.clientSource,
      };
      sesion = null;
    }

    if (!sesion) {
      await this.exigirIngresoNuevo(manager, cuenta, origen, authTime);
    }

    const reemplazadas = await cerrarDonde(
      manager,
      { userId: cuenta.userId, closedAt: IsNull() },
      MotivoDeCierreDeSesion.REPLACED,
      ahora,
      (s) => this.control.marcarPendientes(s),
      (s) => s.clientSource !== origen.clientSource || s.deviceId !== deviceId,
    );

    if (!sesion) {
      // `ON CONFLICT DO NOTHING`: si otro pedido del mismo dispositivo la creó
      // recién, el índice único parcial frena el duplicado y se reusa la suya.
      const alta = await sesiones
        .createQueryBuilder()
        .insert()
        .values({
          userId: cuenta.userId,
          clientSource: origen.clientSource,
          deviceId,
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
        return {
          sesion: creada,
          creada: true,
          ingreso: true,
          reemplazadas,
          vencida,
        };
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
    return {
      sesion,
      creada: false,
      ingreso: otroInicio,
      reemplazadas,
      vencida,
    };
  }

  /**
   * Con la sesión única exigida para la aplicación, abrir una sesión nueva (en
   * cualquier dispositivo: el `deviceId` lo pone el cliente) pide un inicio de
   * sesión de Firebase **posterior** a los cortes de la cuenta:
   *
   * - **Reemplazo**: el `auth_time` del token tiene que ser estrictamente mayor
   *   que el de la sesión reemplazada más nueva de la cuenta en esa aplicación.
   *   Si no, el que quedó afuera volvería con el token que ya tenía (al
   *   recargar, al reabrir el navegador o inventando otro `deviceId`) y echaría
   *   al último ingreso: 401 `SESSION_REPLACED`.
   * - **«Salir de todos»** gana: el token tiene que ser de un inicio de sesión
   *   posterior al último corte (`closed_at` de un `logout_all`, de cualquier
   *   aplicación): 401 `SESSION_CLOSED`.
   *
   * Un token sin `auth_time` no prueba nada: con un corte previo, se rechaza.
   * Reusar la sesión abierta del dispositivo no pasa por acá (ya ganó). Sin la
   * exigencia no se aplica: los clientes que todavía no conocen estos códigos
   * siguen entrando como siempre.
   */
  private async exigirIngresoNuevo(
    manager: EntityManager,
    cuenta: CuentaDeLaSesion,
    origen: OrigenDeLaSesion,
    authTime: Date | null,
  ): Promise<void> {
    if (!this.control.exigida(origen.clientSource)) return;
    const sesiones = manager.getRepository(UserSession);
    const inicio = authTime?.getTime() ?? null;
    const noEsPosterior = (corte: Date) =>
      inicio === null || inicio <= corte.getTime();

    const ultimoCorte = await sesiones.findOne({
      where: {
        userId: cuenta.userId,
        closeReason: MotivoDeCierreDeSesion.LOGOUT_ALL,
      },
      order: { closedAt: 'DESC' },
    });
    if (ultimoCorte?.closedAt && noEsPosterior(ultimoCorte.closedAt)) {
      throw rechazoDeSesion(CODIGOS_DE_SESION.SESSION_CLOSED);
    }

    const ultimoReemplazo = await sesiones.findOne({
      where: {
        userId: cuenta.userId,
        clientSource: origen.clientSource,
        closeReason: MotivoDeCierreDeSesion.REPLACED,
        authTime: Not(IsNull()),
      },
      order: { authTime: 'DESC' },
    });
    if (ultimoReemplazo?.authTime && noEsPosterior(ultimoReemplazo.authTime)) {
      throw rechazoDeSesion(CODIGOS_DE_SESION.SESSION_REPLACED);
    }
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

/**
 * Cierra con `motivo` las sesiones abiertas que cumplen `donde` (y `filtro`, si
 * viene) y devuelve cuáles cerró. Las bloquea antes (`FOR UPDATE`): otro cierre
 * a la vez espera y después no encuentra nada que cerrar.
 */
async function cerrarDonde(
  manager: EntityManager,
  donde: FindOptionsWhere<UserSession>,
  motivo: MotivoDeCierreDeSesion,
  ahora: Date,
  antesDeCerrar: (sesiones: SesionCerrada[]) => Promise<void>,
  filtro: (sesion: UserSession) => boolean = () => true,
): Promise<SesionCerrada[]> {
  const abiertas = await manager.getRepository(UserSession).find({
    where: donde,
    lock: { mode: 'pessimistic_write' },
  });
  const cerrar = abiertas.filter(filtro);
  if (cerrar.length === 0) return [];
  const cerradas = cerrar.map((s) => ({
    sessionId: s.sessionId,
    userId: s.userId,
    clientSource: s.clientSource,
  }));
  // Antes de escribir: si la caché no se puede asegurar, no se cierra nada.
  await antesDeCerrar(cerradas);
  await manager.update(
    UserSession,
    { sessionId: In(cerrar.map((s) => s.sessionId)), closedAt: IsNull() },
    { closedAt: ahora, closeReason: motivo },
  );
  return cerradas;
}

/**
 * Lock por usuario de todo lo que abre o cierra sesiones de la cuenta en
 * `SesionesService`. Se suelta al terminar la transacción.
 */
async function bloquearCuenta(
  manager: EntityManager,
  userId: string,
): Promise<void> {
  await manager.query(
    `SELECT pg_advisory_xact_lock(hashtext('user_session'), hashtext($1))`,
    [userId],
  );
}

/**
 * Un «salir de todos» sin sesiones abiertas igual deja su corte en la base:
 * una fila ya cerrada (`logout_all`) con la hora del corte. Es lo que lee
 * `exigirIngresoNuevo` para que un token de antes no abra una sesión después.
 */
async function dejarConstanciaDeCorte(
  manager: EntityManager,
  userId: string,
  origen: OrigenDeLaSesion,
  ahora: Date,
): Promise<void> {
  await manager
    .getRepository(UserSession)
    .createQueryBuilder()
    .insert()
    .values({
      userId,
      clientSource: origen.clientSource,
      deviceId: origen.deviceId ?? '',
      createdAt: ahora,
      lastSeenAt: ahora,
      expiresAt: new Date(ahora.getTime() + 1),
      authTime: null,
      closedAt: ahora,
      closeReason: MotivoDeCierreDeSesion.LOGOUT_ALL,
      ip: origen.ip?.slice(0, 45) ?? null,
      userAgent: origen.userAgent?.slice(0, 255) ?? null,
    })
    .execute();
}

function canalDe(origen: RequestSource): CanalDeIngreso {
  return origen === RequestSource.ADMIN_PANEL ? 'panel' : 'app';
}
