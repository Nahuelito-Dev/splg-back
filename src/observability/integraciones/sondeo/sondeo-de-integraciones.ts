import {
  BadRequestException,
  HttpException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { conCodigo } from '../../../common/errors/con-codigo';
import { ResendEmailTransport } from '../../../email/infrastructure/resend-email.transport';
import { EmailTransportPort } from '../../../email/ports/email-transport.port';
import { sanitizarError } from '../../../process-run/domain/sanitizar-error';
import { RedisService } from '../../../redis/redis.service';
import { OsrmTableMatrixAdapter } from '../../../routes/osrm-table.adapter';
import { S3Service } from '../../../s3/s3.service';
import { textoDeError } from '../clasificacion';
import { avisarCaida, avisarRecuperacion } from './avisos-de-integracion';
import { IntegracionesConfiguradas } from '../configuracion-de-integraciones';
import { IntegracionObservada } from '../integracion-observada';
import {
  ETIQUETA_DE_INTEGRACION,
  esSondeable,
  type Integracion,
} from '../integraciones';

/** Lo que se espera a un servicio antes de dar el sondeo por fallido. */
export const PLAZO_DEL_SONDEO_MS = 5000;
/** Sondeos seguidos en falla para avisar la caída. */
export const FALLAS_PARA_AVISAR = 2;
/** Entre dos sondeos manuales de la misma integración. */
export const ENFRIAMIENTO_DEL_SONDEO_SEG = 60;
const VIGENCIA_DE_LAS_FALLAS_SEG = 24 * 3600;
const VIGENCIA_DE_LA_CAIDA_SEG = 14 * 24 * 3600;

export const CODIGOS_DEL_SONDEO = {
  INTEGRATION_NOT_PROBEABLE: 'INTEGRATION_NOT_PROBEABLE',
  INTEGRATION_PROBE_COOLDOWN: 'INTEGRATION_PROBE_COOLDOWN',
} as const;

class DemasiadosSondeos extends HttpException {
  constructor(respuesta: object) {
    super(respuesta, 429);
  }
}

export interface ResultadoDelSondeo {
  integration: Integracion;
  /** `false`: sin configuración no se llamó a nadie. */
  configured: boolean;
  ok: boolean;
  durationMs: number | null;
  /** Qué falló, ya saneado. */
  error: string | null;
}

/** Corre `fn` con un plazo: si vence, falla con un error de plazo (`TimeoutError`) y el sondeo no queda colgado. */
export function conPlazo<T>(fn: () => Promise<T>, plazoMs: number): Promise<T> {
  let temporizador: NodeJS.Timeout | undefined;
  const vencido = new Promise<never>((_, rechazar) => {
    temporizador = setTimeout(() => {
      const error = new Error(`Sin respuesta en ${plazoMs / 1000} s`);
      error.name = 'TimeoutError';
      rechazar(error);
    }, plazoMs);
  });
  return Promise.race([fn(), vencido]).finally(() => {
    clearTimeout(temporizador);
  });
}

/**
 * El sondeo liviano de los servicios externos (D-O6) y los avisos de caída.
 * Cada sondeo pasa por `IntegracionObservada` (operación `probe`), así que
 * cuenta como llamada y deja su evento `probe_failed` si falla.
 *
 * Aviso de caída (`integration_down`): tras DOS sondeos seguidos en falla, uno
 * por caída; al volver a andar, `integration_recovered`. El estado de la racha
 * vive en Redis (lo comparten las instancias y sobrevive a un reinicio). Las
 * integraciones sólo pasivas entran por `evaluarPasiva` con la regla `down`
 * de §7.3 y la misma racha.
 */
@Injectable()
export class SondeoDeIntegraciones {
  private readonly logger = new Logger(SondeoDeIntegraciones.name);

  constructor(
    private readonly observada: IntegracionObservada,
    private readonly configuradas: IntegracionesConfiguradas,
    private readonly redis: RedisService,
    private readonly events: EventEmitter2,
    @InjectDataSource() private readonly db: DataSource,
  ) {}

  /** 400 `INTEGRATION_NOT_PROBEABLE` si la integración no tiene sondeo propio. */
  exigirSondeable(integracion: Integracion): void {
    if (esSondeable(integracion)) return;
    throw conCodigo(
      BadRequestException,
      400,
      `${ETIQUETA_DE_INTEGRACION[integracion]} no se sondea: sólo se la mira por el tráfico real`,
      CODIGOS_DEL_SONDEO.INTEGRATION_NOT_PROBEABLE,
    );
  }

  /** Un sondeo por minuto y por integración para el pedido manual (429 si se repite). */
  async reservarSondeoManual(integracion: Integracion): Promise<void> {
    const libre = await this.redis.setIfAbsent(
      `integration-probe:cooldown:${integracion}`,
      ENFRIAMIENTO_DEL_SONDEO_SEG,
    );
    if (libre) return;
    throw conCodigo(
      DemasiadosSondeos,
      429,
      `${ETIQUETA_DE_INTEGRACION[integracion]} se sondeó hace menos de un minuto: esperá antes de volver a hacerlo`,
      CODIGOS_DEL_SONDEO.INTEGRATION_PROBE_COOLDOWN,
    );
  }

  /** Sondea una integración y deja asentada la racha. Nunca lanza. */
  async sondear(integracion: Integracion): Promise<ResultadoDelSondeo> {
    const probar = this.probador(integracion);
    if (!probar || !(await this.configuradas.estaConfigurada(integracion))) {
      return {
        integration: integracion,
        configured: false,
        ok: false,
        durationMs: null,
        error: 'La integración no está configurada',
      };
    }
    const inicio = Date.now();
    let falla: unknown = null;
    try {
      await this.observada.observar(
        integracion,
        'probe',
        null,
        () => conPlazo(() => probar(PLAZO_DEL_SONDEO_MS), PLAZO_DEL_SONDEO_MS),
        { tipoDeFalla: 'probe_failed' },
      );
    } catch (error) {
      falla = error;
    }
    const resultado: ResultadoDelSondeo = {
      integration: integracion,
      configured: true,
      ok: falla === null,
      durationMs: Date.now() - inicio,
      error: falla === null ? null : sanitizarError(textoDeError(falla)),
    };
    await this.asentar(integracion, resultado.ok, resultado.error);
    return resultado;
  }

  /**
   * Una integración sólo pasiva: en falla si su estado es `down` por el tráfico
   * real. Sigue la misma racha que un sondeo.
   */
  async evaluarPasiva(
    integracion: Integracion,
    estaCaida: boolean,
    ultimoError: string | null,
  ): Promise<void> {
    await this.asentar(integracion, !estaCaida, ultimoError);
  }

  private probador(
    integracion: Integracion,
  ): ((plazoMs: number) => Promise<void>) | null {
    switch (integracion) {
      case 's3': {
        const s3 = this.configuradas.buscar(S3Service);
        return s3 ? (plazo) => s3.probe(plazo) : null;
      }
      case 'osrm': {
        const osrm = this.configuradas.buscar(OsrmTableMatrixAdapter);
        return osrm ? (plazo) => osrm.probe(plazo) : null;
      }
      case 'resend': {
        const transporte = this.configuradas.buscar(EmailTransportPort);
        return transporte instanceof ResendEmailTransport
          ? (plazo) => transporte.probe(plazo)
          : null;
      }
      case 'redis':
        return async () => {
          if (!(await this.redis.ping())) throw new Error('Redis no responde');
        };
      case 'postgres':
        return async () => {
          await this.db.query('SELECT 1');
        };
      default:
        return null;
    }
  }

  /**
   * Lleva la racha de fallas de una integración y avisa en las dos puntas: la
   * segunda falla seguida abre la caída (un aviso por caída) y el primer éxito
   * después de fallar la cierra. Si Redis no responde no se avisa: un aviso de
   * menos es mejor que uno repetido.
   */
  private async asentar(
    integracion: Integracion,
    ok: boolean,
    error: string | null,
  ): Promise<void> {
    const claveFallas = `integration-probe:fallas:${integracion}`;
    const claveCaida = `integration-probe:caida:${integracion}`;
    try {
      if (!ok) {
        const seguidas = await this.redis.incrWithExpire(
          claveFallas,
          VIGENCIA_DE_LAS_FALLAS_SEG,
        );
        if (seguidas < FALLAS_PARA_AVISAR) return;
        const desde = String(Date.now());
        const abierta = await this.redis.setexSiNoExiste(
          claveCaida,
          VIGENCIA_DE_LA_CAIDA_SEG,
          desde,
        );
        if (abierta) {
          avisarCaida(
            this.events,
            this.logger,
            integracion,
            desde,
            seguidas,
            error,
          );
          return;
        }
        // Sigue caída: se renueva la vigencia, así una caída de más de 14 días
        // no se toma por una nueva ni vuelve a avisar.
        const abiertaDesde = await this.redis.get(claveCaida);
        if (abiertaDesde !== null) {
          await this.redis.setex(
            claveCaida,
            VIGENCIA_DE_LA_CAIDA_SEG,
            abiertaDesde,
          );
        }
        return;
      }
      const habiaFallas = (await this.redis.get(claveFallas)) !== null;
      const desde = await this.redis.get(claveCaida);
      if (habiaFallas) await this.redis.del(claveFallas);
      if (desde !== null) await this.redis.del(claveCaida);
      // Las sólo pasivas no tienen operación `probe`: su estado sale del tráfico.
      if ((habiaFallas || desde !== null) && esSondeable(integracion)) {
        this.observada.registrarEvento({
          integration: integracion,
          operation: 'probe',
          kind: 'probe_recovered',
          outcome: 'ok',
        });
      }
      if (desde !== null) {
        avisarRecuperacion(this.events, this.logger, integracion, desde);
      }
    } catch (e) {
      this.logger.warn(
        `No se pudo asentar el sondeo de ${integracion}: ${sanitizarError(textoDeError(e))}`,
      );
    }
  }
}
