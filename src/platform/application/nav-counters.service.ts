import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { Between, DataSource, IsNull, MoreThan } from 'typeorm';
import { PausasDeProcesos } from '../../process-run/control/pausas-de-procesos';
import { SupportSessionStatus } from '../../support/domain/support-session.enums';
import { SupportSession } from '../../support/entities/support-session.entity';
import {
  DistributorSubscription,
  SubscriptionStatus,
} from '../modules/entities/distributor-subscription.entity';
import {
  CompanyNavCountersDto,
  PlatformNavCountersDto,
} from '../presentation/dto/nav-counters.dto';
import { PlatformProcessesService } from './platform-processes.service';

/** Con cuánta anticipación se cuenta una prueba por vencer. */
export const AVISO_DE_FIN_DE_PRUEBA_MS = 7 * 24 * 3600_000;

/**
 * Los contadores de pendientes del menú del panel. El panel los pide cada
 * minuto: los de soporte y pruebas son un `COUNT` cada uno; el de procesos usa
 * la misma lectura y la misma regla de salud que el monitor.
 */
@Injectable()
export class NavCountersService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly procesos: PlatformProcessesService,
    private readonly pausas: PausasDeProcesos,
  ) {}

  async dePlataforma(
    ahora: Date = new Date(),
  ): Promise<PlatformNavCountersDto> {
    const [failingProcesses, supportSessionsPending, trialsEndingSoon] =
      await Promise.all([
        this.procesosConAlerta(ahora),
        this.pedidosDeSoporte(ahora),
        this.dataSource.getRepository(DistributorSubscription).count({
          where: {
            status: SubscriptionStatus.TRIAL,
            trialEndsAt: Between(
              ahora,
              new Date(ahora.getTime() + AVISO_DE_FIN_DE_PRUEBA_MS),
            ),
            distributor: { deletedAt: IsNull() },
          },
        }),
      ]);
    return { failingProcesses, supportSessionsPending, trialsEndingSoon };
  }

  async deLaEmpresa(
    distributorId: string,
    ahora: Date = new Date(),
  ): Promise<CompanyNavCountersDto> {
    return {
      supportRequestsToApprove: await this.pedidosDeSoporte(
        ahora,
        distributorId,
      ),
    };
  }

  /** Pendientes en plazo: la caducada espera a que el cron la cierre. */
  private pedidosDeSoporte(
    ahora: Date,
    distributorId?: string,
  ): Promise<number> {
    return this.dataSource.getRepository(SupportSession).count({
      where: {
        status: SupportSessionStatus.PENDING,
        requestExpiresAt: MoreThan(ahora),
        ...(distributorId === undefined ? {} : { distributorId }),
      },
    });
  }

  /** Procesos (no alertas) con alguna alerta; en pausa entero no cuenta. */
  private async procesosConAlerta(ahora: Date): Promise<number> {
    const [estados, pausas] = await Promise.all([
      this.procesos.leerEstados(ahora),
      this.pausas.vigentes(ahora),
    ]);
    const pausados = new Set(
      pausas.filter((p) => p.distributorId === null).map((p) => p.process),
    );
    return PlatformProcessesService.procesosConAlerta(estados, pausados);
  }
}
