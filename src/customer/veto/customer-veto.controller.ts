import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { Auth } from '../../common/decorators/auth.decorator';
import { CurrentDistributor } from '../../common/decorators/current-distributor.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { Permiso } from '../../common/decorators/permiso.decorator';
import { RoleType } from '../../common/constants/role-type.enum';
import { VetoDeClientesService } from './veto-de-clientes.service';
import { VetarClienteDto, VetoDeClienteDto } from './veto.dto';

const SOLO_ADMIN =
  'El administrador general no pone ni levanta vetos (sólo lee la historia): 403.';

/**
 * Veto de un cliente por la distribuidora (API v3). Lo pone y lo levanta sólo el
 * administrador de la empresa con `clientes.gestionar`; el administrador general
 * (con o sin soporte) apenas lee la historia. La historia queda.
 */
@ApiTags('Customers')
@Controller({ path: 'customers', version: '3' })
export class CustomerVetoController {
  constructor(private readonly vetos: VetoDeClientesService) {}

  @Post(':id/veto')
  @Permiso('clientes.gestionar')
  @Auth(RoleType.ADMIN)
  @ApiOperation({
    summary: 'Vetar al cliente en la distribuidora',
    description:
      'Desde ahí el cliente no puede operar con esta empresa: cada ruta de cliente con su `X-Distributor`, y todo pedido, cotización, opción de entrega, invitación de recompra o edición de un pedido nuevo o viejo con ella, responde 403 `CUSTOMER_VETOED_IN_DISTRIBUTOR`. Sobre pedidos ya hechos puede cancelar y reclamar, no editar. Con otras empresas y con el catálogo público opera normal. No toca su cuenta ni sus pedidos. El motivo es obligatorio y queda en la historia y en la auditoría.',
  })
  @ApiParam({ name: 'id', description: 'Customer UUID (`customer_id`)' })
  @ApiCreatedResponse({ type: VetoDeClienteDto })
  @ApiBadRequestResponse({
    description:
      'El id no es un UUID, falta la distribuidora (`MISSING_DISTRIBUTOR`) o el motivo falta, está vacío o pasa de 500 caracteres',
  })
  @ApiForbiddenResponse({
    description: `Es un administrador sin \`clientes.gestionar\` (\`PERMISSION_DENIED\`). ${SOLO_ADMIN}`,
  })
  @ApiNotFoundResponse({
    description: 'El cliente no existe o no es de esta distribuidora',
  })
  @ApiConflictResponse({
    description: 'Ya está vetado (`CUSTOMER_ALREADY_VETOED`)',
  })
  async vetar(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VetarClienteDto,
    @CurrentUser() user: AuthenticatedUser,
    @CurrentDistributor({ required: 'staff' }) distributorId: string,
  ): Promise<VetoDeClienteDto> {
    return this.vetos.vetar(id, distributorId, user.user_id, dto.reason);
  }

  @Delete(':id/veto')
  @Permiso('clientes.gestionar')
  @Auth(RoleType.ADMIN)
  @ApiOperation({
    summary: 'Levantar el veto del cliente en la distribuidora',
    description:
      'Borrado lógico: el veto queda en la historia con quién lo puso, cuándo, por qué y quién lo levantó. Responde el veto levantado. Se puede levantar aunque el cliente ya no esté en la cartera de la empresa.',
  })
  @ApiParam({ name: 'id', description: 'Customer UUID (`customer_id`)' })
  @ApiOkResponse({ type: VetoDeClienteDto })
  @ApiBadRequestResponse({
    description: 'El id no es un UUID o falta la distribuidora',
  })
  @ApiForbiddenResponse({
    description: `Es un administrador sin \`clientes.gestionar\` (\`PERMISSION_DENIED\`). ${SOLO_ADMIN}`,
  })
  @ApiNotFoundResponse({
    description: 'El cliente no existe o no es de esta distribuidora',
  })
  @ApiConflictResponse({
    description: 'No está vetado (`CUSTOMER_NOT_VETOED`)',
  })
  @HttpCode(HttpStatus.OK)
  async levantar(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @CurrentDistributor({ required: 'staff' }) distributorId: string,
  ): Promise<VetoDeClienteDto> {
    return this.vetos.levantar(id, distributorId, user.user_id);
  }

  @Get(':id/vetos')
  @Permiso('clientes.ver')
  @Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
  @ApiOperation({
    summary: 'Historia de vetos del cliente en la distribuidora',
    description:
      'Del más nuevo al más viejo; el vigente es el que tiene `liftedAt` en null.',
  })
  @ApiParam({ name: 'id', description: 'Customer UUID (`customer_id`)' })
  @ApiOkResponse({ type: VetoDeClienteDto, isArray: true })
  @ApiBadRequestResponse({
    description: 'El id no es un UUID o falta la distribuidora',
  })
  @ApiForbiddenResponse({
    description:
      'Es un administrador sin `clientes.ver` (`PERMISSION_DENIED`); el administrador general sin sesión de soporte ni empresa propia (`SUPPORT_SESSION_REQUIRED`)',
  })
  @ApiNotFoundResponse({
    description: 'El cliente no existe o no es de esta distribuidora',
  })
  async historial(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentDistributor({ required: 'staff' }) distributorId: string,
  ): Promise<VetoDeClienteDto[]> {
    return this.vetos.historial(id, distributorId);
  }
}
