import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Res,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { RoleType } from '../common/constants/role-type.enum';
import { Auth } from '../common/decorators/auth.decorator';
import { SinDistribuidora } from '../common/decorators/sin-distribuidora.decorator';
import {
  AccesoPedidoHacePoco,
  CompanyAdminsService,
} from './application/company-admins.service';
import {
  BlockCompanyAdminDto,
  CompanyAdminAccessLinkDto,
  CompanyAdminBlockDto,
  CompanyAdminCreatedDto,
  CompanyAdminReasonDto,
  CreateCompanyAdminDto,
} from './dto/company-admins.dto';

const ID_INVALIDO =
  'El identificador de la empresa o de la cuenta no es un UUID';
const NO_EXISTE_EMPRESA =
  'La empresa no existe o está dada de baja (`COMPANY_NOT_FOUND`)';
const NO_EXISTE_CUENTA =
  'La cuenta no es un administrador de esa empresa: un super administrador, un cliente, un chofer o el administrador de otra empresa también dan 404 (`COMPANY_ADMIN_NOT_FOUND`)';
const MOTIVO_INVALIDO =
  '`reason` que falta, no es texto o tiene menos de 5 o más de 500 caracteres (sin los espacios de las puntas); un campo que no corresponde';

/**
 * Los administradores de una empresa, del lado de la plataforma (API v3, sólo
 * `super_admin`, alcance `plataforma`). La empresa sale de la ruta: no se leen
 * `X-Distributor` ni `X-Support-Session`, y no hace falta una sesión de
 * soporte. Todo lleva `reason`.
 */
@ApiTags('Platform')
@Auth(RoleType.SUPER_ADMIN)
@SinDistribuidora()
@Controller({ path: 'platform/companies/:id/admins', version: '3' })
export class CompanyAdminsController {
  constructor(private readonly administradores: CompanyAdminsService) {}

  @Post()
  @ApiOperation({
    summary: 'Dar de alta a un administrador de una empresa',
    description:
      'Crea la cuenta sin contraseña y su perfil de administrador en la empresa, y encola un correo con el enlace para que cree la suya (el enlace no viaja en la respuesta ni queda en logs). Respeta el tope de administradores del plan. Sirve también con la empresa suspendida. Queda en la auditoría con el motivo y la empresa lo ve en su bandeja.',
  })
  @ApiParam({ name: 'id', description: 'Distributor UUID' })
  @ApiCreatedResponse({ type: CompanyAdminCreatedDto })
  @ApiBadRequestResponse({
    description: `${ID_INVALIDO}; \`fullName\` de 2 a 120 caracteres sin < ni >; \`email\` que no es un correo; \`phoneNumber\` que no es E.164; ${MOTIVO_INVALIDO}`,
  })
  @ApiNotFoundResponse({ description: NO_EXISTE_EMPRESA })
  @ApiConflictResponse({
    description:
      'El correo (`EMAIL_ALREADY_REGISTERED`) o el teléfono (`PHONE_ALREADY_REGISTERED`) ya tienen una cuenta; la empresa llegó al tope de administradores de su plan (`PLAN_LIMIT_REACHED`)',
  })
  @ApiServiceUnavailableResponse({
    description:
      'El servicio de cuentas (Firebase) no respondió: no se creó nada (`FIREBASE_UNAVAILABLE`)',
  })
  crear(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateCompanyAdminDto,
  ): Promise<CompanyAdminCreatedDto> {
    return this.administradores.crear(id, dto);
  }

  @Post(':userId/access-link')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Volver a enviar el acceso a un administrador',
    description:
      'Encola otro correo con el enlace para crear la contraseña. Responde 202: el enlace no viaja en la respuesta. Una vez cada 5 minutos por cuenta (429 con `Retry-After` en segundos).',
  })
  @ApiParam({ name: 'id', description: 'Distributor UUID' })
  @ApiParam({ name: 'userId', description: 'User UUID del administrador' })
  @ApiAcceptedResponse({ type: CompanyAdminAccessLinkDto })
  @ApiBadRequestResponse({ description: `${ID_INVALIDO}; ${MOTIVO_INVALIDO}` })
  @ApiNotFoundResponse({
    description: `${NO_EXISTE_EMPRESA}; ${NO_EXISTE_CUENTA}`,
  })
  @ApiConflictResponse({
    description: 'La cuenta está bloqueada (`COMPANY_ADMIN_BLOCKED`)',
  })
  @ApiResponse({
    status: 429,
    description:
      'Se pidió otro acceso para esa cuenta hace menos de 5 minutos (`COMPANY_ADMIN_ACCESS_LINK_COOLDOWN`); el encabezado `Retry-After` dice cuántos segundos faltan',
  })
  async reenviarAcceso(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: CompanyAdminReasonDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CompanyAdminAccessLinkDto> {
    try {
      return await this.administradores.reenviarAcceso(id, userId, dto.reason);
    } catch (error) {
      if (error instanceof AccesoPedidoHacePoco) {
        res.setHeader('Retry-After', String(error.retryAfterSeconds));
      }
      throw error;
    }
  }

  @Patch(':userId/block')
  @ApiOperation({
    summary: 'Bloquear o desbloquear a un administrador',
    description:
      'Con las mismas reglas y efectos que el bloqueo desde la empresa: cierra sus sesiones, revoca sus tokens y corta sus conexiones en tiempo real; no deja a la empresa sin un administrador activo. Pedir el estado que ya tiene responde 200 con `changed: false`, sin efecto, sin auditoría de datos y sin aviso a la empresa.',
  })
  @ApiParam({ name: 'id', description: 'Distributor UUID' })
  @ApiParam({ name: 'userId', description: 'User UUID del administrador' })
  @ApiOkResponse({ type: CompanyAdminBlockDto })
  @ApiBadRequestResponse({
    description: `${ID_INVALIDO}; \`blocked\` que no es verdadero o falso; ${MOTIVO_INVALIDO}`,
  })
  @ApiNotFoundResponse({
    description: `${NO_EXISTE_EMPRESA}; ${NO_EXISTE_CUENTA}`,
  })
  @ApiConflictResponse({
    description:
      'Es el último administrador activo de la empresa o el último que puede gestionar roles y permisos',
  })
  bloquear(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: BlockCompanyAdminDto,
  ): Promise<CompanyAdminBlockDto> {
    return this.administradores.bloquear(id, userId, dto.blocked, dto.reason);
  }
}
