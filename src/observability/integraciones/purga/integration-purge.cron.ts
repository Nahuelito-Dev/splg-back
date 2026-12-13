import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { errorMessage } from '../../../common/errors/error-message';
import { ZONA_ARGENTINA } from '../../../common/utils/dias-argentina';
import { ProcessName } from '../../../process-run/domain/process-catalog';
import {
  marcarSaltada,
  registrarErrorAtrapado,
} from '../../../process-run/process-run.context';
import { ConRegistro } from '../../../process-run/process-run.recorder';
import { RedisService } from '../../../redis/redis.service';

/** Cuántos días se conserva cada cosa si el entorno no dice otra (DISENO-OBSERVABILIDAD §9, D-O7). */
export const RETENCION_DE_LLAMADAS_POR_OMISION_DIAS = 7;
export const RETENCION_DE_EVENTOS_POR_OMISION_DIAS = 30;
export const RETENCION_DE_PAGOS_POR_OMISION_DIAS = 180;
/** Filas por lote: la purga no traba la base. */
export const FILAS_POR_LOTE_DE_PURGA = 5000;
/** Tope de lotes por corrida: una acumulación enorme se termina en las corridas siguientes. */
const LOTES_MAXIMOS = 200;
const DIA_MS = 24 * 3600_000;

export interface ResultadoDeLaPurga {
  minutes: number;
  events: number;
  paymentEvents: number;
}

/**
 * La purga diaria (04:40, hora argentina) de la telemetría de los servicios
 * externos: los baldes por minuto a los 7 días, los eventos a los 30 y los de
 * Mercado Pago que se refieren a un pago a los 180 (el plazo de un
 * contracargo). Cada plazo se cambia con su variable de entorno. Borra en
 * lotes de 5000 filas.
 */
@Injectable()
export class IntegrationPurgeCron {
  static readonly CERROJO = 'cron:integration-purge';
  static readonly CERROJO_TTL_MS = 10 * 60_000;

  private readonly logger = new Logger(IntegrationPurgeCron.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly config: ConfigService,
    private readonly redis: RedisService,
  ) {}

  @Cron('0 40 4 * * *', { timeZone: ZONA_ARGENTINA })
  @ConRegistro(ProcessName.INTEGRATION_PURGE)
  async ejecutar(): Promise<ResultadoDeLaPurga | undefined> {
    try {
      const bloqueo = await this.redis.withLock(
        IntegrationPurgeCron.CERROJO,
        IntegrationPurgeCron.CERROJO_TTL_MS,
        () => this.purgar(),
      );
      if (bloqueo.obtenido) return bloqueo.valor;
      marcarSaltada();
    } catch (error) {
      registrarErrorAtrapado(error, true);
      this.logger.error(
        `Purga de integraciones: la ejecución falló: ${errorMessage(error)}`,
      );
    }
    return undefined;
  }

  async purgar(ahora: Date = new Date()): Promise<ResultadoDeLaPurga> {
    const antes = (variable: string, porOmision: number): Date =>
      new Date(
        ahora.getTime() -
          this.config.get<number>(variable, porOmision) * DIA_MS,
      );
    const llamadas = antes(
      'INTEGRATION_MINUTE_RETENTION_DAYS',
      RETENCION_DE_LLAMADAS_POR_OMISION_DIAS,
    );
    const eventos = antes(
      'INTEGRATION_EVENT_RETENTION_DAYS',
      RETENCION_DE_EVENTOS_POR_OMISION_DIAS,
    );
    const pagos = antes(
      'PAYMENT_EVENT_RETENTION_DAYS',
      RETENCION_DE_PAGOS_POR_OMISION_DIAS,
    );
    const minutes = await this.enLotes(
      `DELETE FROM "integration_call_minute"
        WHERE ctid IN (SELECT ctid FROM "integration_call_minute" WHERE "bucket" < $1 LIMIT ${FILAS_POR_LOTE_DE_PURGA})`,
      [llamadas],
    );
    // Primero los de pagos (plazo largo), después el resto: cada uno con su plazo.
    const paymentEvents = await this.enLotes(
      `DELETE FROM "integration_event"
        WHERE "event_id" IN (
          SELECT "event_id" FROM "integration_event"
           WHERE "integration" = 'mercadopago' AND "ref_type" = 'payment' AND "created_at" < $1
           LIMIT ${FILAS_POR_LOTE_DE_PURGA})`,
      [pagos],
    );
    const events = await this.enLotes(
      `DELETE FROM "integration_event"
        WHERE "event_id" IN (
          SELECT "event_id" FROM "integration_event"
           WHERE "created_at" < $1
             AND NOT ("integration" = 'mercadopago' AND "ref_type" = 'payment')
           LIMIT ${FILAS_POR_LOTE_DE_PURGA})`,
      [eventos],
    );
    return { minutes, events, paymentEvents };
  }

  /** Repite el `DELETE` (que ya trae su `LIMIT`) hasta que un lote sale incompleto. */
  private async enLotes(sql: string, valores: unknown[]): Promise<number> {
    let total = 0;
    for (let lote = 0; lote < LOTES_MAXIMOS; lote++) {
      const [, borradas]: [unknown, number] = await this.db.query(sql, valores);
      total += Number(borradas);
      if (Number(borradas) < FILAS_POR_LOTE_DE_PURGA) break;
    }
    return total;
  }
}
