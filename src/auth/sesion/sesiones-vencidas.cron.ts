import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { errorMessage } from '../../common/errors/error-message';
import { ProcessName } from '../../process-run/domain/process-catalog';
import {
  marcarSaltada,
  registrarErrorAtrapado,
} from '../../process-run/process-run.context';
import { ConRegistro } from '../../process-run/process-run.recorder';
import { RedisService } from '../../redis/redis.service';
import { MotivoDeCierreDeSesion } from './entities/user-session.entity';

/** Cuántas sesiones cierra cada `UPDATE`: la transacción y los locks son chicos. */
export const LOTE_DE_SESIONES_VENCIDAS = 500;
/** Tope de lotes por corrida (50.000 sesiones): lo que sobre lo toma la siguiente. */
export const MAX_LOTES_POR_CORRIDA = 100;

export interface ResultadoDelBarridoDeSesiones {
  closed: number;
}

/**
 * Cierra con `expired` las sesiones de usuario abiertas cuyo `expires_at` ya
 * pasó y que ningún dispositivo volvió a usar (la que vuelve la cierra
 * `SesionesService.abrir`). La sesión registra y no controla el acceso, así que
 * no corre con urgencia: una vez por hora, un único barrido global.
 *
 * Por lotes (`FOR UPDATE SKIP LOCKED`): no carga la tabla ni toma locks largos,
 * y es idempotente (las ya cerradas no entran en el `WHERE`). Con varias
 * instancias corre una sola (cerrojo distribuido).
 */
@Injectable()
export class SesionesVencidasCron {
  static readonly CERROJO = 'cron:user-session-expiry';
  static readonly CERROJO_TTL_MS = 10 * 60_000;

  private readonly logger = new Logger(SesionesVencidasCron.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly redis: RedisService,
  ) {}

  @Cron('0 15 * * * *') // cada hora, al minuto 15
  @ConRegistro(ProcessName.USER_SESSION_EXPIRY)
  async cerrarVencidas(): Promise<ResultadoDelBarridoDeSesiones | undefined> {
    try {
      const bloqueo = await this.redis.withLock(
        SesionesVencidasCron.CERROJO,
        SesionesVencidasCron.CERROJO_TTL_MS,
        () => this.barrer(),
      );
      if (bloqueo.obtenido) return bloqueo.valor;
      marcarSaltada();
      this.logger.log('Sesiones vencidas: las está procesando otra instancia');
    } catch (error) {
      registrarErrorAtrapado(error, true);
      this.logger.error(
        `Sesiones vencidas: la ejecución falló: ${errorMessage(error)}`,
      );
    }
    return undefined;
  }

  /** Cierra las vencidas de a lotes y devuelve cuántas cerró en total. */
  async barrer(
    ahora: Date = new Date(),
  ): Promise<ResultadoDelBarridoDeSesiones> {
    let closed = 0;
    for (let lote = 0; lote < MAX_LOTES_POR_CORRIDA; lote++) {
      const cerradas = await this.cerrarUnLote(ahora);
      closed += cerradas;
      if (cerradas < LOTE_DE_SESIONES_VENCIDAS) break;
    }
    if (closed > 0) {
      this.logger.log(`Sesiones vencidas cerradas: ${closed}`);
    }
    return { closed };
  }

  private async cerrarUnLote(ahora: Date): Promise<number> {
    const [, cerradas] = await this.dataSource.query<[unknown, number]>(
      `UPDATE "user_session"
          SET "closed_at" = $1, "close_reason" = $2
        WHERE "session_id" IN (
          SELECT "session_id" FROM "user_session"
           WHERE "closed_at" IS NULL AND "expires_at" <= $1
           ORDER BY "expires_at"
           LIMIT $3
           FOR UPDATE SKIP LOCKED
        )`,
      [ahora, MotivoDeCierreDeSesion.EXPIRED, LOTE_DE_SESIONES_VENCIDAS],
    );
    return cerradas;
  }
}
