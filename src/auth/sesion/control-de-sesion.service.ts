import {
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Not, Repository } from 'typeorm';
import { conCodigo } from '../../common/errors/con-codigo';
import { errorMessage } from '../../common/errors/error-message';
import { RedisService } from '../../redis/redis.service';
import { RequestSource } from '../enum/request-source.enum';
import {
  CODIGOS_DE_SESION,
  MENSAJES_DE_SESION,
  type CodigoDeSesion,
} from './codigos-de-sesion';
import {
  MotivoDeCierreDeSesion,
  UserSession,
} from './entities/user-session.entity';

/**
 * Cuánto vale en la caché el estado de una sesión abierta. Los cierres que
 * hace `SesionesService` (reemplazo, salida, vencimiento al reusar) la pisan
 * antes del commit (`marcarPendientes`); los que ocurren dentro de la
 * transacción de otro módulo (bloqueo, baja, cambio de clave, baja de la
 * empresa) y el barrido de vencidas se ven a lo sumo en este plazo.
 */
export const VIGENCIA_DE_ABIERTA_EN_CACHE_SEC = 30;
/** Una sesión cerrada no se reabre nunca: su marca puede durar mucho. */
export const VIGENCIA_DE_CERRADA_EN_CACHE_SEC = 24 * 60 * 60;
/**
 * La marca «se está cerrando»: mientras está, la caché no sirve la sesión
 * (se lee la base) y nadie puede guardarla abierta (las abiertas se guardan
 * con `NX`). Dura más que cualquier transacción de cierre.
 */
export const VIGENCIA_DE_PENDIENTE_EN_CACHE_SEC = 120;
const MARCA_PENDIENTE = JSON.stringify({ pendiente: true });

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MOTIVOS = new Set<string>(Object.values(MotivoDeCierreDeSesion));
const ORIGENES = new Set<string>(Object.values(RequestSource));

/** Lo que hace falta saber de una sesión para dejar pasar un pedido. */
export interface EstadoDeSesion {
  userId: string;
  clientSource: RequestSource;
  /** `null` si está abierta. */
  closeReason: MotivoDeCierreDeSesion | null;
}

/** Una sesión que se acaba de cerrar, para marcarla en la caché. */
export interface SesionCerrada {
  sessionId: string;
  userId: string;
  clientSource: RequestSource;
}

/** El 503 de un cierre que no se pudo asegurar en la caché: no se aplica. */
export function cacheDeSesionesNoDisponible(): ServiceUnavailableException {
  return conCodigo(
    ServiceUnavailableException,
    503,
    'No pudimos cerrar las otras sesiones ahora: probá de nuevo en unos segundos',
    CODIGOS_DE_SESION.SESSION_CACHE_UNAVAILABLE,
  );
}

export function claveDeSesion(sessionId: string): string {
  return `sesion-de-usuario:${sessionId.toLowerCase()}`;
}

/**
 * La sesión única: si un pedido (o un socket) puede usar la sesión que dice
 * `X-Session-Id`. La usan `AuthGuard` y el handshake de los sockets: la regla
 * es una sola.
 *
 * - La sesión tiene que existir, ser de esa cuenta y de esa aplicación
 *   (si no, `SESSION_INVALID`) y estar abierta (si la reemplazó otro ingreso,
 *   `SESSION_REPLACED`; si se cerró por otro motivo, `SESSION_CLOSED`).
 * - Sin el encabezado, pasa salvo que la aplicación lo exija
 *   (`SESION_UNICA_PANEL` para el panel, `SESION_UNICA_APPS` para las dos
 *   apps): `SESSION_REQUIRED`.
 *
 * El estado se lee de Redis y, si no está o Redis falla, de la base. Una falla
 * de la base se propaga (500): nunca se deja pasar por no poder verificar.
 */
@Injectable()
export class ControlDeSesionService {
  /** Esperas entre reintentos de `marcarCerradas` (ms). */
  static RETROCESO_MS: readonly number[] = [50, 200, 800];

  private readonly logger = new Logger(ControlDeSesionService.name);

  constructor(
    @InjectRepository(UserSession)
    private readonly sesiones: Repository<UserSession>,
    private readonly redis: RedisService,
    private readonly config: ConfigService,
  ) {}

  /** La aplicación exige `X-Session-Id` en cada pedido autenticado. */
  exigida(origen: RequestSource): boolean {
    const clave =
      origen === RequestSource.ADMIN_PANEL
        ? 'SESION_UNICA_PANEL'
        : 'SESION_UNICA_APPS';
    const valor = this.config.get<boolean | string>(clave);
    return valor === true || valor === 'true';
  }

  /**
   * El rechazo que corresponde (o `null` si pasa) para la sesión del
   * encabezado `sessionId` de la cuenta `userId` desde la aplicación `origen`.
   */
  async evaluar(
    sessionId: unknown,
    userId: string,
    origen: RequestSource,
  ): Promise<CodigoDeSesion | null> {
    if (sessionId === undefined || sessionId === null || sessionId === '') {
      return this.exigida(origen) ? CODIGOS_DE_SESION.SESSION_REQUIRED : null;
    }
    if (typeof sessionId !== 'string' || !UUID_RE.test(sessionId)) {
      return CODIGOS_DE_SESION.SESSION_INVALID;
    }
    const estado = await this.estado(sessionId);
    if (!estado || estado.userId !== userId || estado.clientSource !== origen) {
      return CODIGOS_DE_SESION.SESSION_INVALID;
    }
    if (estado.closeReason === MotivoDeCierreDeSesion.REPLACED) {
      return CODIGOS_DE_SESION.SESSION_REPLACED;
    }
    if (estado.closeReason !== null) return CODIGOS_DE_SESION.SESSION_CLOSED;
    return null;
  }

  /** Como `evaluar`, pero lanza el 401 con su `code`. */
  async verificar(
    sessionId: unknown,
    userId: string,
    origen: RequestSource,
  ): Promise<void> {
    const rechazo = await this.evaluar(sessionId, userId, origen);
    if (rechazo) throw rechazoDeSesion(rechazo);
  }

  /**
   * Primer tiempo del cierre, DENTRO de la transacción y antes de escribir:
   * pisa lo cacheado de cada sesión con la marca «pendiente». Desde ahí la
   * caché no la sirve como abierta (ni la puede volver a guardar abierta una
   * lectura que vea la base de antes del commit). Si Redis no responde, 503
   * `SESSION_CACHE_UNAVAILABLE` y la transacción se revierte: nunca queda
   * cerrada en la base con la abierta todavía en la caché. Si después la
   * transacción se revierte, la marca sólo hace que se lea la base un rato.
   */
  async marcarPendientes(sesiones: readonly SesionCerrada[]): Promise<void> {
    for (const sesion of sesiones) {
      try {
        await this.redis.setex(
          claveDeSesion(sesion.sessionId),
          VIGENCIA_DE_PENDIENTE_EN_CACHE_SEC,
          MARCA_PENDIENTE,
        );
      } catch (error) {
        this.logger.error(
          `No se pudo marcar pendiente la sesión ${sesion.sessionId}: ${errorMessage(error)}`,
        );
        throw cacheDeSesionesNoDisponible();
      }
    }
  }

  /**
   * Segundo tiempo, ya confirmado el cierre: deja la marca de cerrada con el
   * motivo (así la sesión se rechaza sin ir a la base). Con reintentos; si
   * igual falla, queda en el log y no pasa nada grave: la marca «pendiente»
   * sigue mandando a la base hasta vencer, y la base ya dice cerrada.
   */
  async marcarCerradas(
    cerradas: readonly SesionCerrada[],
    motivo: MotivoDeCierreDeSesion,
  ): Promise<void> {
    for (const sesion of cerradas) {
      const estado: EstadoDeSesion = {
        userId: sesion.userId,
        clientSource: sesion.clientSource,
        closeReason: motivo,
      };
      for (let intento = 0; ; intento++) {
        try {
          await this.redis.setex(
            claveDeSesion(sesion.sessionId),
            VIGENCIA_DE_CERRADA_EN_CACHE_SEC,
            JSON.stringify(estado),
          );
          break;
        } catch (error) {
          const espera = ControlDeSesionService.RETROCESO_MS[intento];
          if (espera === undefined) {
            this.logger.error(
              `No se pudo marcar cerrada la sesión ${sesion.sessionId} en la caché (${intento + 1} intentos): ${errorMessage(error)}`,
            );
            break;
          }
          await new Promise((r) => setTimeout(r, espera));
        }
      }
    }
  }

  /**
   * De estas sesiones, las que la base ya tiene cerradas, con su motivo. Sin
   * caché: es la revisión periódica de los sockets, que tiene que ver lo que
   * cerró un cierre cuyo aviso se perdió (caída entre el commit y el evento).
   */
  async cerradasEnLaBase(
    sessionIds: readonly string[],
  ): Promise<Map<string, MotivoDeCierreDeSesion>> {
    const cerradas = new Map<string, MotivoDeCierreDeSesion>();
    if (sessionIds.length === 0) return cerradas;
    const filas = await this.sesiones.find({
      where: { sessionId: In([...sessionIds]), closedAt: Not(IsNull()) },
      select: { sessionId: true, closeReason: true },
    });
    for (const fila of filas) {
      if (fila.closeReason) {
        cerradas.set(fila.sessionId.toLowerCase(), fila.closeReason);
      }
    }
    return cerradas;
  }

  private async estado(sessionId: string): Promise<EstadoDeSesion | null> {
    const clave = claveDeSesion(sessionId);
    let cacheado: string | null = null;
    try {
      cacheado = await this.redis.get(clave);
    } catch (error) {
      this.logger.warn(
        `Caché de sesiones no disponible, se lee la base: ${errorMessage(error)}`,
      );
    }
    const delCache = cacheado === null ? null : leerEstado(cacheado);
    if (delCache) return delCache;

    const fila = await this.sesiones.findOne({
      where: { sessionId },
      select: {
        sessionId: true,
        userId: true,
        clientSource: true,
        closeReason: true,
      },
    });
    if (!fila) return null;
    const estado: EstadoDeSesion = {
      userId: fila.userId,
      clientSource: fila.clientSource,
      closeReason: fila.closeReason,
    };
    try {
      if (estado.closeReason === null) {
        await this.redis.setexSiNoExiste(
          clave,
          VIGENCIA_DE_ABIERTA_EN_CACHE_SEC,
          JSON.stringify(estado),
        );
      } else {
        await this.redis.setex(
          clave,
          VIGENCIA_DE_CERRADA_EN_CACHE_SEC,
          JSON.stringify(estado),
        );
      }
    } catch (error) {
      this.logger.warn(
        `No se pudo guardar la sesión ${sessionId} en la caché: ${errorMessage(error)}`,
      );
    }
    return estado;
  }
}

/** El 401 de un rechazo de sesión: `{ statusCode, message, error, code }`. */
export function rechazoDeSesion(code: CodigoDeSesion): UnauthorizedException {
  return conCodigo(UnauthorizedException, 401, MENSAJES_DE_SESION[code], code);
}

/** Lo cacheado, si tiene la forma esperada; si no, se ignora y se va a la base. */
function leerEstado(texto: string): EstadoDeSesion | null {
  let valor: unknown;
  try {
    valor = JSON.parse(texto);
  } catch {
    return null;
  }
  if (typeof valor !== 'object' || valor === null) return null;
  const { userId, clientSource, closeReason } = valor as Record<
    string,
    unknown
  >;
  if (typeof userId !== 'string' || typeof clientSource !== 'string') {
    return null;
  }
  if (!ORIGENES.has(clientSource)) return null;
  if (
    closeReason !== null &&
    (typeof closeReason !== 'string' || !MOTIVOS.has(closeReason))
  ) {
    return null;
  }
  return {
    userId,
    clientSource: clientSource as RequestSource,
    closeReason: closeReason as MotivoDeCierreDeSesion | null,
  };
}
