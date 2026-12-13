import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { RoleType } from '../common/constants/role-type.enum';
import { Alcance } from '../common/decorators/alcance.decorator';
import { Auth } from '../common/decorators/auth.decorator';
import { CurrentDistributor } from '../common/decorators/current-distributor.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AdminNotificationsService } from './admin-notifications.service';
import {
  AdminNotificationListV3ResponseDto,
  AdminNotificationV3ResponseDto,
  ReadAllResponseDto,
  UnreadCountV3ResponseDto,
} from './dto/admin-notification-response.dto';
import {
  QueryAdminNotificationsV3Dto,
  ReadAllQueryV3Dto,
} from './dto/query-admin-notifications-v3.dto';

/**
 * Bandeja de avisos del panel (API v3). Igual que la v2, más el tema de cada
 * aviso (`category`): sirve a la bandeja de una empresa y a la de la plataforma
 * con el mismo aislamiento: el administrador ve la de su distribuidora; el
 * super admin, la del `X-Distributor` en modo soporte y, fuera de él, la de la
 * plataforma.
 */
@ApiTags('Admin notifications')
@Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
@Alcance('ambos')
@Controller({ path: 'admin-notifications', version: '3' })
export class AdminNotificationsV3Controller {
  constructor(private readonly service: AdminNotificationsService) {}

  @Get()
  @ApiOperation({
    summary: 'Bandeja de avisos, con su tema',
    description:
      'Los más nuevos primero. `readAt` es la lectura de quien consulta; `category` es el tema del aviso. Con `unread=true` sólo los que no leyó; con `unread=false`, sólo los leídos. `category` filtra por tema y se combina con `unread` y la paginación.',
  })
  @ApiOkResponse({ type: AdminNotificationListV3ResponseDto })
  @ApiBadRequestResponse({
    description: 'Filtro, tema o paginación inválidos',
  })
  listar(
    @Query() query: QueryAdminNotificationsV3Dto,
    @CurrentUser('user_id') userId: string,
    @CurrentDistributor() distributorId: string | null,
  ): Promise<AdminNotificationListV3ResponseDto> {
    return this.service.listarV3(userId, distributorId, query);
  }

  @Get('unread-count')
  @ApiOperation({
    summary: 'Cuántos avisos no leí, en total y por tema',
    description:
      '`byCategory` trae los seis temas, en 0 si no hay; `count` es la suma.',
  })
  @ApiOkResponse({ type: UnreadCountV3ResponseDto })
  contarSinLeer(
    @CurrentUser('user_id') userId: string,
    @CurrentDistributor() distributorId: string | null,
  ): Promise<UnreadCountV3ResponseDto> {
    return this.service.contarSinLeerV3(userId, distributorId);
  }

  @Patch('read-all')
  @ApiOperation({
    summary: 'Marcar como leídos los avisos, todos o los de un tema',
    description:
      'Sólo los avisos del alcance de quien pide y sólo para quien pide. Con `category`, únicamente los de ese tema.',
  })
  @ApiOkResponse({ type: ReadAllResponseDto })
  @ApiBadRequestResponse({ description: 'El tema no es del vocabulario' })
  marcarTodosLeidos(
    @Query() query: ReadAllQueryV3Dto,
    @CurrentUser('user_id') userId: string,
    @CurrentDistributor() distributorId: string | null,
  ): Promise<ReadAllResponseDto> {
    return this.service.marcarTodosLeidos(
      userId,
      distributorId,
      query.category,
    );
  }

  @Patch(':id/read')
  @ApiOperation({
    summary: 'Marcar un aviso como leído',
    description:
      'Idempotente: si ya estaba leído devuelve la lectura original.',
  })
  @ApiOkResponse({ type: AdminNotificationV3ResponseDto })
  @ApiBadRequestResponse({ description: 'El id no es un UUID' })
  @ApiNotFoundResponse({
    description: 'No existe, o es de otra distribuidora',
  })
  marcarLeido(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser('user_id') userId: string,
    @CurrentDistributor() distributorId: string | null,
  ): Promise<AdminNotificationV3ResponseDto> {
    return this.service.marcarLeidoV3(userId, distributorId, id);
  }
}
