import { MODULE_METADATA } from '@nestjs/common/constants';
import { PlatformController } from './platform.controller';
import { PlatformCompaniesController } from './platform-companies.controller';
import { PlatformModule } from './platform.module';
import { PlatformTechnicalSettingsController } from './presentation/platform-technical-settings.controller';
import { PlatformConsoleController } from './presentation/platform-console.controller';
import { PlatformMetricsRepository } from './infrastructure/platform-metrics.repository';
import {
  CompanyModulesController,
  MeFeaturesController,
} from './modules/company-modules.controller';
import { CompanyModulesService } from './modules/company-modules.service';
import { PlatformModulesController } from './modules/platform-modules.controller';
import { PublicFeaturesController } from './modules/public-features.controller';
import { CompanyAdminsController } from './company-admins.controller';
import { CompanyStatusController } from './company-status.controller';
import {
  CompanyModulesV3Controller,
  PlatformModulesV3Controller,
  PlatformProcessListV3Controller,
} from './presentation/platform-monitor-v3.controller';
import {
  CompanyNavCountersController,
  PlatformNavCountersController,
} from './presentation/nav-counters.controller';
import { OnboardingController } from './onboarding/onboarding.controller';
import { OnboardingService } from './onboarding/onboarding.service';
import { PlatformTemplatesController } from './templates/platform-templates.controller';
import { PlatformTemplatesService } from './templates/platform-templates.service';

describe('PlatformModule', () => {
  it('registra los controllers público, de E3, de empresa propia y de módulos con su lado de lectura', () => {
    const controllers: unknown = Reflect.getMetadata(
      MODULE_METADATA.CONTROLLERS,
      PlatformModule,
    );
    const providers: unknown = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      PlatformModule,
    );
    expect(controllers).toEqual([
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
    ]);
    expect(providers).toEqual(
      expect.arrayContaining([
        PlatformMetricsRepository,
        CompanyModulesService,
        PlatformTemplatesService,
        OnboardingService,
      ]),
    );
  });
});
