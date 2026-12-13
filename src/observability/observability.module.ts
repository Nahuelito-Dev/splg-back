import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminNotification } from '../admin-notifications/entities/admin-notification.entity';
import { AuditLog } from '../audit/entities/audit-log.entity';
import { DistributorModule } from '../distributor/distributor.module';
import { ProcessRun } from '../process-run/entities/process-run.entity';
import { IntegracionesConfiguradas } from './integraciones/configuracion-de-integraciones';
import { ConsultasDeIntegraciones } from './integraciones/consultas-de-integraciones';
import { IntegracionesModule } from './integraciones/integraciones.module';
import {
  PlatformCompanyIntegrationsController,
  PlatformIntegrationsController,
} from './integraciones/platform-integrations.controller';
import { IntegrationPurgeCron } from './integraciones/purga/integration-purge.cron';
import { IntegrationProbeCron } from './integraciones/sondeo/integration-probe.cron';
import { SondeoDeIntegraciones } from './integraciones/sondeo/sondeo-de-integraciones';
import { TrazasController } from './traza/trazas.controller';
import { TrazasService } from './traza/trazas.service';

/**
 * Observabilidad de la plataforma (DISENO-OBSERVABILIDAD): la traza de punta a
 * punta (O1) y los servicios externos (O5): estado, bitácora, sondeo y purga.
 * La huella de errores vive en `errores/` y la usa el registrador de corridas.
 */
@Module({
  imports: [
    IntegracionesModule,
    DistributorModule,
    TypeOrmModule.forFeature([AuditLog, ProcessRun, AdminNotification]),
  ],
  controllers: [
    TrazasController,
    PlatformIntegrationsController,
    PlatformCompanyIntegrationsController,
  ],
  providers: [
    TrazasService,
    IntegracionesConfiguradas,
    ConsultasDeIntegraciones,
    SondeoDeIntegraciones,
    IntegrationProbeCron,
    IntegrationPurgeCron,
  ],
})
export class ObservabilityModule {}
