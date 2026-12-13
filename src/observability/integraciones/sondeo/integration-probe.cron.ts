import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { errorMessage } from '../../../common/errors/error-message';
import { TechnicalSettingsService } from '../../../distributor/technical-settings/technical-settings.service';
import {
  PROCESO_DEL_SONDEO,
  TIC_DEL_SONDEO_MIN,
} from '../../../distributor/technical-settings/technical-settings';
import { ProcessName } from '../../../process-run/domain/process-catalog';
import {
  esCorridaManual,
  marcarSaltada,
  marcarSinTrabajo,
  registrarErrorAtrapado,
} from '../../../process-run/process-run.context';
import { ConRegistro } from '../../../process-run/process-run.recorder';
import { RedisService } from '../../../redis/redis.service';
import { ConsultasDeIntegraciones } from '../consultas-de-integraciones';
import {
  INTEGRACIONES,
  SIN_EMPRESA,
  SONDEABLES,
  esSondeable,
} from '../integraciones';
import { SondeoDeIntegraciones } from './sondeo-de-integraciones';

export interface ResultadoDelCicloDeSondeo {
  probed: number;
  failed: number;
  notConfigured: number;
  passiveDown: number;
}

const MARCA_DE_LA_ULTIMA = 'integration-probe:ultima';
/** Un poco menos que el período: el tic de 5 minutos nunca cae justo en el vencimiento. */
const MARGEN_MS = 30_000;

/**
 * El proceso `integration_probe`: cada 5 minutos sondea S3, OSRM, Resend, Redis
 * y Postgres (cada sondeo con su plazo y aislado de los demás) y mira por el
 * tráfico real a las que sólo son pasivas (Mercado Pago, Firebase, el lector).
 * Con varias instancias corre una sola (cerrojo). La frecuencia es un ajuste
 * técnico de la plataforma (`integration_probe.frequencyMinutes`, múltiplo del
 * tic); un pedido manual la saltea.
 */
@Injectable()
export class IntegrationProbeCron {
  static readonly CERROJO = 'cron:integration-probe';
  static readonly CERROJO_TTL_MS = 60_000;

  private readonly logger = new Logger(IntegrationProbeCron.name);

  constructor(
    private readonly sondeo: SondeoDeIntegraciones,
    private readonly consultas: ConsultasDeIntegraciones,
    private readonly ajustes: TechnicalSettingsService,
    private readonly redis: RedisService,
  ) {}

  @Cron('0 */5 * * * *')
  @ConRegistro(ProcessName.INTEGRATION_PROBE)
  async ejecutar(): Promise<ResultadoDelCicloDeSondeo | undefined> {
    try {
      const bloqueo = await this.redis.withLock(
        IntegrationProbeCron.CERROJO,
        IntegrationProbeCron.CERROJO_TTL_MS,
        () => this.ciclo(),
      );
      if (bloqueo.obtenido) return bloqueo.valor;
      marcarSaltada();
      this.logger.log('Sondeo de integraciones: lo corre otra instancia');
    } catch (error) {
      registrarErrorAtrapado(error, true);
      this.logger.error(
        `Sondeo de integraciones: la ejecución falló: ${errorMessage(error)}`,
      );
    }
    return undefined;
  }

  async ciclo(ahora: Date = new Date()): Promise<ResultadoDelCicloDeSondeo> {
    const resultado: ResultadoDelCicloDeSondeo = {
      probed: 0,
      failed: 0,
      notConfigured: 0,
      passiveDown: 0,
    };
    if (!esCorridaManual() && !(await this.leToca())) {
      marcarSinTrabajo();
      return resultado;
    }
    // Cada sondeo va aparte: uno colgado o que lance no frena a los demás.
    const sondeos = await Promise.allSettled(
      SONDEABLES.map((integracion) => this.sondeo.sondear(integracion)),
    );
    for (const s of sondeos) {
      if (s.status === 'rejected') {
        resultado.failed += 1;
        this.logger.warn(
          `Un sondeo falló sin resultado: ${errorMessage(s.reason)}`,
        );
      } else if (!s.value.configured) resultado.notConfigured += 1;
      else if (s.value.ok) resultado.probed += 1;
      else resultado.failed += 1;
    }
    const estados = await this.consultas.resumen(ahora);
    for (const integracion of INTEGRACIONES.filter((i) => !esSondeable(i))) {
      const fila = estados.find((e) => e.integration === integracion);
      // Sin configurar o sin tráfico (`unknown`) no hay evidencia: ni de caída ni
      // de que volvió. Dejar de recibir llamadas no es recuperarse.
      if (
        !fila ||
        fila.state === 'not_configured' ||
        fila.state === 'unknown'
      ) {
        continue;
      }
      const caida = fila.state === 'down';
      if (caida) resultado.passiveDown += 1;
      await this.sondeo.evaluarPasiva(integracion, caida, fila.lastError);
    }
    return resultado;
  }

  /**
   * ¿Ya pasó la frecuencia configurada desde el último ciclo? La marca se toma
   * de una vez (`SET NX PX`): con varias instancias o un tic doble, corre uno.
   */
  private async leToca(): Promise<boolean> {
    const minutos = await this.frecuenciaMin();
    return this.redis.setIfAbsentMs(
      MARCA_DE_LA_ULTIMA,
      Math.max(1000, minutos * 60_000 - MARGEN_MS),
    );
  }

  private async frecuenciaMin(): Promise<number> {
    try {
      const vigentes = await this.ajustes.vigentes(
        SIN_EMPRESA,
        PROCESO_DEL_SONDEO,
      );
      return vigentes.valores.frequencyMinutes ?? TIC_DEL_SONDEO_MIN;
    } catch (error) {
      this.logger.warn(
        `No se pudo leer la frecuencia del sondeo, rige la de fábrica: ${errorMessage(error)}`,
      );
      return TIC_DEL_SONDEO_MIN;
    }
  }
}
