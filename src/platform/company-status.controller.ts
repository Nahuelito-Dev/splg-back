import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { RoleType } from '../common/constants/role-type.enum';
import { Auth } from '../common/decorators/auth.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { SinDistribuidora } from '../common/decorators/sin-distribuidora.decorator';
import { CompanyStatusService } from './application/company-status.service';
import {
  ChangeCompanyStatusDto,
  CompanyStatusChangeDto,
  CompanyStatusHistoryQueryDto,
  CompanyStatusHistoryResponseDto,
} from './dto/company-status.dto';

const ID_INVALIDO = 'El identificador de la empresa no es un UUID';
const NO_EXISTE =
  'La empresa no existe o está dada de baja (`COMPANY_NOT_FOUND`)';

/**
 * Estado de una empresa, del lado de la plataforma (API v3, sólo
 * `super_admin`, alcance `plataforma`). La empresa sale de la ruta: no se leen
 * `X-Distributor` ni `X-Support-Session`.
 */
@ApiTags('Platform')
@Auth(RoleType.SUPER_ADMIN)
@SinDistribuidora()
@Controller({ path: 'platform/companies', version: '3' })
export class CompanyStatusController {
  constructor(private readonly estados: CompanyStatusService) {}

  @Post(':id/status')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Suspender, reactivar o pasar a prueba una empresa',
    description:
      'Transiciones: `active` ↔ `trial`, `active` → `suspended`, `trial` → `suspended`, `suspended` → `active` | `trial`. Con motivo; queda en el historial (`GET …/status-history`) y en la auditoría. Suspendida, la empresa no opera: su personal y sus clientes reciben 403 `COMPANY_SUSPENDED` en la request siguiente (salvo el chat y los tickets con la plataforma y los accesos de soporte) y se cortan sus conexiones de tiempo real; el administrador general la sigue viendo en modo soporte, en sólo lectura.',
  })
  @ApiParam({ name: 'id', description: 'Distributor UUID' })
  @ApiOkResponse({ type: CompanyStatusChangeDto })
  @ApiBadRequestResponse({
    description: `${ID_INVALIDO}; \`status\` que no es \`active\`, \`trial\` ni \`suspended\`; \`reason\` que falta, no es texto o tiene menos de 5 o más de 500 caracteres (sin los espacios de las puntas); un campo que no corresponde`,
  })
  @ApiNotFoundResponse({ description: NO_EXISTE })
  @ApiConflictResponse({
    description:
      'Ya está en ese estado (`COMPANY_STATUS_UNCHANGED`); transición no permitida (`COMPANY_STATUS_TRANSITION_INVALID`); la empresa está en un estado de facturación (`past_due`, `restricted`, `cancelled`) que no se cambia a mano (`COMPANY_STATUS_NOT_MANAGEABLE`); o es la empresa propia de la plataforma y se la quiere suspender (`PLATFORM_COMPANY_CANNOT_BE_SUSPENDED`)',
  })
  @ApiServiceUnavailableResponse({
    description:
      'La caché del acceso (Redis) no respondió: el cambio no se aplicó, se reintenta (`COMPANY_STATUS_CACHE_UNAVAILABLE`)',
  })
  cambiar(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ChangeCompanyStatusDto,
    @CurrentUser('user_id') actorUserId: string,
  ): Promise<CompanyStatusChangeDto> {
    return this.estados.cambiar(id, dto.status, dto.reason, actorUserId);
  }

  @Get(':id/status-history')
  @ApiOperation({
    summary: 'Historial de estados de una empresa',
    description:
      'Del más nuevo al más viejo: estado anterior y nuevo, motivo, actor (id y nombre al momento del cambio; id `null` en lo que dejó la migración) y fecha. `total` cuenta todos los cambios, aunque la página venga vacía.',
  })
  @ApiParam({ name: 'id', description: 'Distributor UUID' })
  @ApiOkResponse({ type: CompanyStatusHistoryResponseDto })
  @ApiBadRequestResponse({
    description: `${ID_INVALIDO}; \`limit\` fuera de 1 a 100 o \`offset\` negativo o no entero`,
  })
  @ApiNotFoundResponse({ description: NO_EXISTE })
  historial(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: CompanyStatusHistoryQueryDto,
  ): Promise<CompanyStatusHistoryResponseDto> {
    return this.estados.historial(id, query.limit, query.offset);
  }
}
