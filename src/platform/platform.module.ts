import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { S3Module } from '../s3/s3.module';
import { PlatformController } from './platform.controller';
import { PlatformActivityService } from './application/platform-activity.service';
import { PlatformCompaniesService } from './application/platform-companies.service';
import { PlatformProcessesService } from './application/platform-processes.service';
import { PlatformScheduleService } from './application/platform-schedule.service';
import { PlatformUsageService } from './application/platform-usage.service';
import { PlatformMetricsRepository } from './infrastructure/platform-metrics.repository';
import { PlatformConsoleController } from './presentation/platform-console.controller';
import { PlatformCompaniesController } from './platform-companies.controller';
import {
  CompanyModulesController,
  MeFeaturesController,
} from './modules/company-modules.controller';
import { CompanyModulesService } from './modules/company-modules.service';
import {
  CompanyModulesV3Controller,
  PlatformModulesV3Controller,
  PlatformProcessListV3Controller,
} from './presentation/platform-monitor-v3.controller';
import {
  CompanyNavCountersController,
  PlatformNavCountersController,
} from './presentation/nav-counters.controller';
import { NavCountersService } from './application/nav-counters.service';
import { EstadoDeLosModulos } from './modules/estado-de-los-modulos.service';
import { ModulosDeLaEmpresaRepository } from './modules/modulos-de-la-empresa.repository';
import { PlatformModulesController } from './modules/platform-modules.controller';
import { PublicFeaturesController } from './modules/public-features.controller';
import { CompanyStatusController } from './company-status.controller';
import { CompanyAdminsController } from './company-admins.controller';
import { CompanyAdminsService } from './application/company-admins.service';
import { CompanyStatusService } from './application/company-status.service';
import { CompanyStatusHistory } from './entities/company-status-history.entity';
import { AdminModule } from '../admin/admin.module';
import { CashModule } from '../cash/cash.module';
import { CoverageZoneModule } from '../coverage-zone/coverage-zone.module';
import { EmailModule } from '../email/email.module';
import { LeadModule } from '../lead/lead.module';
import { EmployeeModule } from '../employee/employee.module';
import { FleetModule } from '../fleet/fleet.module';
import { GasCylinderModule } from '../gascylinder/gascylinder.module';
import { RoleModule } from '../role/role.module';
import { StockModule } from '../stock/stock.module';
import { UsersModule } from '../users/users.module';
import { OnboardingRun } from './onboarding/entities/onboarding-run.entity';
import { OnboardingCleanupCron } from './onboarding/onboarding-cleanup.cron';
import { CompanyWatchCron } from './application/company-watch.cron';
import { OnboardingCleanupService } from './onboarding/onboarding-cleanup.service';
import { OnboardingController } from './onboarding/onboarding.controller';
import { OnboardingService } from './onboarding/onboarding.service';
import { PlatformTechnicalSettingsService } from './application/platform-technical-settings.service';
import { PlatformTechnicalSettingsController } from './presentation/platform-technical-settings.controller';
import { PlatformTemplate } from './templates/entities/platform-template.entity';
import { PlatformTemplatesController } from './templates/platform-templates.controller';
import { PlatformTemplatesService } from './templates/platform-templates.service';

/**
 * Lo de la plataforma dueña del sistema: nombre y contacto (E0, público) y el
 * panel de plataforma (E3, sólo el administrador general): tablero, empresas,
 * procesos, uso del lector, actividad y frecuencia de las tareas programadas;
 * y los módulos por distribuidora (P1): los que cambia la plataforma, los que
 * ve la empresa y los que leen las apps; y el alta guiada con sus plantillas
 * (P7), que crea la empresa con los servicios dueños de cada recurso.
 * `DistributorModule` y `ProcessRunModule` son globales.
 */
@Module({
  imports: [
    S3Module,
    TypeOrmModule.forFeature([
      CompanyStatusHistory,
      PlatformTemplate,
      OnboardingRun,
    ]),
    // El alta guiada: cada recurso lo crea su servicio, en una transacción.
    RoleModule,
    UsersModule,
    AdminModule,
    EmployeeModule,
    GasCylinderModule,
    CoverageZoneModule,
    CashModule,
    StockModule,
    FleetModule,
    EmailModule,
    LeadModule,
  ],
  controllers: [
    PlatformController,
    PlatformConsoleController,
    PlatformCompaniesController,
    PlatformModulesController,
    CompanyModulesController,
    MeFeaturesController,
    PublicFeaturesController,
    CompanyStatusController,
    CompanyAdminsController,
    PlatformProcessListV3Controller,
    PlatformModulesV3Controller,
    CompanyModulesV3Controller,
    PlatformTemplatesController,
    OnboardingController,
    PlatformNavCountersController,
    PlatformTechnicalSettingsController,
    CompanyNavCountersController,
  ],
  providers: [
    PlatformMetricsRepository,
    PlatformCompaniesService,
    PlatformProcessesService,
    PlatformUsageService,
    PlatformActivityService,
    PlatformScheduleService,
    PlatformTechnicalSettingsService,
    ModulosDeLaEmpresaRepository,
    CompanyModulesService,
    EstadoDeLosModulos,
    CompanyStatusService,
    CompanyAdminsService,
    PlatformTemplatesService,
    OnboardingService,
    OnboardingCleanupService,
    OnboardingCleanupCron,
    CompanyWatchCron,
    NavCountersService,
  ],
})
export class PlatformModule {}
