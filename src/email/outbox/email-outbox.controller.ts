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
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { RoleType } from '../../common/constants/role-type.enum';
import { Auth } from '../../common/decorators/auth.decorator';
import { CurrentDistributor } from '../../common/decorators/current-distributor.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Idempotent } from '../../common/decorators/idempotent.decorator';
import { Permiso } from '../../common/decorators/permiso.decorator';
import {
  DescartarCorreoDto,
  DescarteDeCorreoDto,
  EmailOutboxDetailDto,
  EmailOutboxPageDto,
  QueryEmailOutboxDto,
  ReenvioDeCorreoDto,
} from './dto/email-outbox.dto';
import { EmailOutboxService } from './email-outbox.service';

const SIN_SESION =
  'Sin token, o token vencido (401 de la autenticación); ver 401';
const SIN_PERMISO =
  'Sin el permiso (`auditoria.ver` para leer, `avisos.reenviar` para reenviar o descartar), un rol que no es de gestión, o super admin sin sesión de soporte (`SUPPORT_SESSION_REQUIRED`); en modo soporte las escrituras dan `SUPPORT_READ_ONLY`';
const NO_EXISTE =
  'El correo no existe o es de otra distribuidora (`EMAIL_OUTBOX_NOT_FOUND`)';
const ID_INVALIDO = 'El id no es un UUID (`INVALID_ID`)';

/**
 * Cola de correos (API v3): lo que el sistema tiene que mandar, lo que se está
 * reintentando y lo que no pudo salir, con reenvío y descarte a mano. Siempre
 * dentro de la distribuidora de la sesión; nunca devuelve el contenido del
 * correo ni la dirección completa.
 */
@ApiTags('Cola de correos (v3)')
@ApiUnauthorizedResponse({ description: SIN_SESION })
@Controller({ path: 'email-outbox', version: '3' })
export class EmailOutboxController {
  constructor(private readonly correos: EmailOutboxService) {}

  @Get()
  @Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
  @Permiso('auditoria.ver')
  @ApiOperation({
    summary:
      'Correos de la cola (pendientes, fallidos, descartados y enviados)',
    description:
      'Los más nuevos primero, paginado. Filtros: `status` (`pending`, `sent`, `failed`, `discarded`), `type`, `from`/`to` (día en que se encoló, hora de Argentina), `term` (destinatario enmascarado o asunto) y `orderId`. Un correo `pending` con `attempts` mayor que 0 se está reintentando. `canResend` dice si el panel puede ofrecer «Reenviar». Siempre dentro de una distribuidora: el super admin necesita sesión de soporte de la empresa.',
  })
  @ApiOkResponse({ type: EmailOutboxPageDto })
  @ApiBadRequestResponse({
    description:
      'Filtro inválido: `status` fuera del enum, `from`/`to` que no son fecha, `orderId` que no es UUID, `limit` fuera de 1 a 100 u `offset` fuera de 0 a 10 000',
  })
  @ApiForbiddenResponse({ description: SIN_PERMISO })
  listar(
    @Query() query: QueryEmailOutboxDto,
    @CurrentDistributor({ required: true }) distributorId: string,
  ): Promise<EmailOutboxPageDto> {
    return this.correos.listar(distributorId, query);
  }

  @Get(':id')
  @Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
  @Permiso('auditoria.ver')
  @ApiOperation({
    summary: 'Detalle de un correo de la cola',
    description:
      'Con los últimos 10 intentos (`attemptLog`) y las filas del registro de avisos que lo cerraron (`notifications`). Sin el HTML ni la dirección completa.',
  })
  @ApiParam({ name: 'id', description: 'Correo de la cola (UUID)' })
  @ApiOkResponse({ type: EmailOutboxDetailDto })
  @ApiBadRequestResponse({ description: ID_INVALIDO })
  @ApiForbiddenResponse({ description: SIN_PERMISO })
  @ApiNotFoundResponse({ description: NO_EXISTE })
  detalle(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentDistributor({ required: true }) distributorId: string,
  ): Promise<EmailOutboxDetailDto> {
    return this.correos.detalle(id, distributorId);
  }

  @Post(':id/resend')
  @HttpCode(HttpStatus.ACCEPTED)
  @Idempotent()
  @Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
  @Permiso('avisos.reenviar')
  @ApiOperation({
    summary: 'Reenviar un correo fallido o descartado',
    description:
      'Lo vuelve a `pending` con los intentos en cero y turno ya; el trabajador lo toma en el próximo tic (hasta 10 s). Un correo común vencido renueva su vigencia; uno con enlace (recuperación de contraseña, verificación) vencido no se puede reenviar: el cliente tiene que pedirlo de nuevo. Admite `Idempotency-Key`. Queda en la auditoría.',
  })
  @ApiParam({ name: 'id', description: 'Correo de la cola (UUID)' })
  @ApiAcceptedResponse({ type: ReenvioDeCorreoDto })
  @ApiBadRequestResponse({ description: ID_INVALIDO })
  @ApiForbiddenResponse({ description: SIN_PERMISO })
  @ApiNotFoundResponse({ description: NO_EXISTE })
  @ApiConflictResponse({
    description:
      '`EMAIL_NOT_RESENDABLE` (está `pending` o `sent`, el tipo no es reenviable, ya no tiene cuerpo o tiene más de 7 días), `EMAIL_EXPIRED` (el enlace venció) o `EMAIL_RECIPIENT_CHANGED` (la persona ya no está activa, ya no es de la empresa o cambió de correo)',
  })
  @ApiTooManyRequestsResponse({
    description:
      '`EMAIL_RESEND_COOLDOWN`: se reenvió hace menos de 60 segundos',
  })
  reenviar(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentDistributor({ required: true }) distributorId: string,
    @CurrentUser('user_id') actorUserId: string,
  ): Promise<ReenvioDeCorreoDto> {
    return this.correos.reenviar(id, distributorId, actorUserId);
  }

  @Post(':id/discard')
  @HttpCode(HttpStatus.OK)
  @Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
  @Permiso('avisos.reenviar')
  @ApiOperation({
    summary: 'Descartar un correo que no salió',
    description:
      'Lo cierra como `discarded` (motivo `manual`) y deja la fila en el registro de avisos. Sirve para un correo fallido o todavía pendiente; repetirlo sobre uno ya descartado no cambia nada. Queda en la auditoría.',
  })
  @ApiParam({ name: 'id', description: 'Correo de la cola (UUID)' })
  @ApiOkResponse({ type: DescarteDeCorreoDto })
  @ApiBadRequestResponse({
    description: `${ID_INVALIDO}, o \`reason\` que no es texto o pasa de 200 caracteres`,
  })
  @ApiForbiddenResponse({ description: SIN_PERMISO })
  @ApiNotFoundResponse({ description: NO_EXISTE })
  @ApiConflictResponse({
    description: '`EMAIL_ALREADY_SENT`: el correo ya salió',
  })
  descartar(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() _dto: DescartarCorreoDto,
    @CurrentDistributor({ required: true }) distributorId: string,
    @CurrentUser('user_id') actorUserId: string,
  ): Promise<DescarteDeCorreoDto> {
    return this.correos.descartar(id, distributorId, actorUserId);
  }
}
