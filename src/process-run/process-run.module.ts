import { Global, Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DistributorModule } from '../distributor/distributor.module';
import { AdminNotification } from '../admin-notifications/entities/admin-notification.entity';
import { ProcessRun } from './entities/process-run.entity';
import { User } from '../users/entities/user.entity';
import { ProcessRunController } from './process-run.controller';
import { ProcessRunRecorder } from './process-run.recorder';
import { ProcessRunService } from './process-run.service';
import { ProcessRunWatchCron } from './process-run-watch.cron';
import { EmpresasParaProceso } from './empresas-para-proceso';
import { RachasDeFallas } from './rachas-de-fallas';
import { ControlDeProcesos } from './control/control-de-procesos.service';
import { ProcessControl } from './control/entities/process-control.entity';
import { PausasDeProcesos } from './control/pausas-de-procesos';
import { ProcesosEjecutables } from './control/procesos-ejecutables';
import {
  PlatformProcessesController,
  ProcessRunCompaniesController,
} from './platform-processes.controller';
import { ProcessCompanyState } from './por-empresa/entities/process-company-state.entity';
import { ProcessRunCompany } from './por-empresa/entities/process-run-company.entity';
import { EstadoPorEmpresaService } from './por-empresa/estado-por-empresa.service';
import { MonitorDeProcesos } from './por-empresa/monitor-de-procesos.service';

/**
 * Monitoreo de los procesos automáticos (F31). Global para que el registrador
 * quede instalado apenas arranca la app, sin que cada módulo con un `@Cron` lo
 * importe: `@ConRegistro` lo encuentra solo. También exporta
 * `EmpresasParaProceso`, el recorrido de las empresas de cada proceso.
 *
 * Monitor O2 y O3: el estado por empresa (`por-empresa/`) y el control desde
 * la plataforma (`control/`: pausas, corrida manual, cortacircuito).
 */
@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([
      ProcessRun,
      AdminNotification,
      ProcessRunCompany,
      ProcessCompanyState,
      ProcessControl,
      User,
    ]),
    DistributorModule,
    DiscoveryModule,
  ],
  controllers: [
    ProcessRunController,
    PlatformProcessesController,
    ProcessRunCompaniesController,
  ],
  providers: [
    ProcessRunRecorder,
    ProcessRunService,
    ProcessRunWatchCron,
    EmpresasParaProceso,
    RachasDeFallas,
    PausasDeProcesos,
    EstadoPorEmpresaService,
    ProcesosEjecutables,
    ControlDeProcesos,
    MonitorDeProcesos,
  ],
  exports: [
    ProcessRunRecorder,
    ProcessRunService,
    EmpresasParaProceso,
    PausasDeProcesos,
    MonitorDeProcesos,
  ],
})
export class ProcessRunModule {}
