import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { RoleType } from '../../common/constants/role-type.enum';
import { Auth } from '../../common/decorators/auth.decorator';
import {
  CurrentDistributor,
  MENSAJE_FALTA_DISTRIBUIDORA,
} from '../../common/decorators/current-distributor.decorator';
import { SinDistribuidora } from '../../common/decorators/sin-distribuidora.decorator';
import { PlatformProcessesService } from '../application/platform-processes.service';
import { CompanyModulesService } from '../modules/company-modules.service';
import { CompanyModuleV3Dto, OwnModuleV3Dto } from '../modules/dto/modules.dto';
import { PlatformProcessesV3ResponseDto } from './dto/platform-response.dto';

/**
 * El listado de procesos del monitor (DISENO-OBSERVABILIDAD §7.1, API v3). La
 * ficha de cada proceso y sus acciones están en `PlatformProcessesController`.
 * `GET /v2/platform/processes` sigue con su contrato anterior.
 */
@ApiTags('Platform')
@Auth(RoleType.SUPER_ADMIN)
@SinDistribuidora()
@Controller({ path: 'platform/processes', version: '3' })
export class PlatformProcessListV3Controller {
  constructor(private readonly processes: PlatformProcessesService) {}

  @Get()
  @ApiOperation({
    summary: 'Monitoreo agregado de los procesos automáticos',
    description:
      'Por proceso: cuántas empresas hay en cada estado de salud, alertas actuales (un proceso en pausa no cuenta), corridas fallidas en 24 h y la última corrida; más su módulo (`moduleKey`), si se puede correr a mano (`manualRun`), si está en pausa (`paused`), cuántas empresas lo tienen en pausa o con el cortacircuito abierto, el objetivo de servicio de 7 días (`slo`) y la tendencia de la semana (`trend7d`). La ficha de cada uno está en `GET /v3/platform/processes/{process}`.',
  })
  @ApiOkResponse({ type: PlatformProcessesV3ResponseDto })
  list(): Promise<PlatformProcessesV3ResponseDto> {
    return this.processes.resumenV3();
  }
}

/**
 * Los módulos de una empresa con su operación, del lado de la plataforma
 * (DISENO-OBSERVABILIDAD §7.7, API v3). El cambio de un módulo sigue en
 * `PUT /v2/platform/companies/:id/modules/:key`.
 */
@ApiTags('Platform')
@Auth(RoleType.SUPER_ADMIN)
@SinDistribuidora()
@Controller({ path: 'platform/companies', version: '3' })
export class PlatformModulesV3Controller {
  constructor(private readonly modulos: CompanyModulesService) {}

  @Get(':id/modules')
  @ApiOperation({
    summary: 'Módulos de una empresa, con cómo vienen operando',
    description:
      'Lo mismo que `GET /v2/platform/companies/{id}/modules` más `operation`: la peor salud de los procesos automáticos del módulo en esa empresa, su última corrida y su última corrida correcta.',
  })
  @ApiParam({ name: 'id', description: 'Distributor UUID' })
  @ApiOkResponse({ type: CompanyModuleV3Dto, isArray: true })
  @ApiBadRequestResponse({
    description: 'El identificador de la empresa no es un UUID',
  })
  @ApiNotFoundResponse({
    description:
      'La empresa no existe o está dada de baja (`COMPANY_NOT_FOUND`)',
  })
  list(@Param('id', ParseUUIDPipe) id: string): Promise<CompanyModuleV3Dto[]> {
    return this.modulos.deLaPlataformaV3(id);
  }
}

/**
 * Los módulos de la propia empresa con su estado (DISENO-OBSERVABILIDAD §7.8,
 * API v3). El tenant sale del perfil (admin), de la sesión de soporte o de la
 * empresa propia: ningún parámetro acepta otra distribuidora.
 */
@ApiTags('Company')
@Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
@Controller({ path: 'company/modules', version: '3' })
export class CompanyModulesV3Controller {
  constructor(private readonly modulos: CompanyModulesService) {}

  @Get()
  @ApiOperation({
    summary: 'Los módulos de mi empresa, con su estado',
    description:
      'Lo mismo que `GET /v2/company/modules` más `status`: si el módulo está funcionando, en pausa (con el mensaje de la plataforma), apagado por la empresa o no incluido, su última actividad y cuándo vuelve a correr. Nunca lleva errores, trazas, corridas ni instancias.',
  })
  @ApiOkResponse({ type: OwnModuleV3Dto, isArray: true })
  @ApiBadRequestResponse({
    description: `${MENSAJE_FALTA_DISTRIBUIDORA} (\`MISSING_DISTRIBUTOR\`)`,
  })
  list(
    @CurrentDistributor({ required: true }) distributorId: string,
  ): Promise<OwnModuleV3Dto[]> {
    return this.modulos.deLaEmpresaV3(distributorId);
  }
}
