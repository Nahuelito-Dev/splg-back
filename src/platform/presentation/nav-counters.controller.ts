import { Controller, Get } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { RoleType } from '../../common/constants/role-type.enum';
import { Auth } from '../../common/decorators/auth.decorator';
import {
  CurrentDistributor,
  MENSAJE_FALTA_DISTRIBUIDORA,
} from '../../common/decorators/current-distributor.decorator';
import { Permiso } from '../../common/decorators/permiso.decorator';
import { SinControlDeAcceso } from '../../common/decorators/sin-control-de-acceso.decorator';
import { SinDistribuidora } from '../../common/decorators/sin-distribuidora.decorator';
import { NavCountersService } from '../application/nav-counters.service';
import {
  CompanyNavCountersDto,
  PlatformNavCountersDto,
} from './dto/nav-counters.dto';

/** Los pendientes del menú de la plataforma (sólo el administrador general). */
@ApiTags('Platform')
@Auth(RoleType.SUPER_ADMIN)
@SinDistribuidora()
@Controller({ path: 'platform/nav-counters', version: '3' })
export class PlatformNavCountersController {
  constructor(private readonly contadores: NavCountersService) {}

  @Get()
  @ApiOperation({
    summary: 'Contadores de pendientes del menú de la plataforma',
    description:
      'Procesos automáticos con alertas (la misma regla de salud del monitor: atrasado, fallido o trabado; un proceso en pausa no cuenta), pedidos de soporte esperando la aprobación de la empresa y pruebas que vencen en 7 días o menos (las ya vencidas no cuentan). El panel lo consulta cada minuto.',
  })
  @ApiOkResponse({ type: PlatformNavCountersDto })
  obtener(): Promise<PlatformNavCountersDto> {
    return this.contadores.dePlataforma();
  }
}

/**
 * Los pendientes del menú de la empresa. `@SinControlDeAcceso()`: como en
 * `/v2/support-access`, una empresa suspendida sigue decidiendo quién mira sus
 * datos.
 */
@ApiTags('Company')
@Auth(RoleType.ADMIN)
@SinControlDeAcceso()
@Controller({ path: 'company/nav-counters', version: '3' })
export class CompanyNavCountersController {
  constructor(private readonly contadores: NavCountersService) {}

  @Get()
  @Permiso('soporte.ver')
  @ApiOperation({
    summary: 'Contadores de pendientes del menú de mi empresa',
    description:
      'Pedidos de soporte a mi empresa, en plazo, esperando aprobación. La empresa sale del perfil: ningún parámetro acepta otra.',
  })
  @ApiOkResponse({ type: CompanyNavCountersDto })
  @ApiBadRequestResponse({
    description: `${MENSAJE_FALTA_DISTRIBUIDORA} (\`MISSING_DISTRIBUTOR\`)`,
  })
  obtener(
    @CurrentDistributor({ required: true }) distributorId: string,
  ): Promise<CompanyNavCountersDto> {
    return this.contadores.deLaEmpresa(distributorId);
  }
}
