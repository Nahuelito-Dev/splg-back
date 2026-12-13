import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { errorMessage } from '../../common/errors/error-message';
import { ProcessName } from '../../process-run/domain/process-catalog';
import {
  marcarSaltada,
  registrarErrorAtrapado,
} from '../../process-run/process-run.context';
import { ConRegistro } from '../../process-run/process-run.recorder';
import { RedisService } from '../../redis/redis.service';
import {
  OnboardingCleanupService,
  type ResultadoDeLimpieza,
} from './onboarding-cleanup.service';

/** Minutos sin terminar tras los que un intento de alta se da por abandonado. */
export const ABANDONO_POR_DEFECTO_MIN = 15;

/**
 * El proceso programado que limpia las cuentas de Firebase de las altas
 * guiadas fallidas o abandonadas (`OnboardingCleanupService`). Cada diez
 * minutos; con varias instancias corre una sola (cerrojo distribuido) y el
 * cerrojo se libera pase lo que pase. Idempotente.
 *
 * `ONBOARDING_PENDING_STALE_MINUTES` (por omisión 15): un alta tarda segundos,
 * así que un intento `pending` más viejo que eso es de un proceso caído.
 */
@Injectable()
export class OnboardingCleanupCron {
  static readonly CERROJO = 'cron:onboarding-cleanup';
  static readonly CERROJO_TTL_MS = 5 * 60_000;

  private readonly logger = new Logger(OnboardingCleanupCron.name);

  constructor(
    private readonly limpieza: OnboardingCleanupService,
    private readonly redis: RedisService,
    private readonly config: ConfigService,
  ) {}

  @Cron('0 */10 * * * *')
  @ConRegistro(ProcessName.ONBOARDING_CLEANUP)
  async limpiar(): Promise<ResultadoDeLimpieza | undefined> {
    try {
      const minutos = this.config.get<number>(
        'ONBOARDING_PENDING_STALE_MINUTES',
        ABANDONO_POR_DEFECTO_MIN,
      );
      const bloqueo = await this.redis.withLock(
        OnboardingCleanupCron.CERROJO,
        OnboardingCleanupCron.CERROJO_TTL_MS,
        () => this.limpieza.barrer(minutos),
      );
      if (bloqueo.obtenido) {
        const r = bloqueo.valor;
        if (r.deleted + r.linked + r.kept + r.failed > 0) {
          this.logger.log(
            `Alta guiada: ${r.deleted} cuenta(s) borrada(s), ${r.linked} ligada(s) a un usuario, ${r.kept} para reintentar, ${r.failed} con error`,
          );
        }
        return r;
      }
      marcarSaltada();
      this.logger.log('Alta guiada: la limpieza la procesa otra instancia');
    } catch (error) {
      registrarErrorAtrapado(error, true);
      this.logger.error(
        `Alta guiada: la limpieza falló: ${errorMessage(error)}`,
      );
    }
  }
}
