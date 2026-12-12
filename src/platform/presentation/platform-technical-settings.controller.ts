import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Put,
} from '@nestjs/common';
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
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { SinDistribuidora } from '../../common/decorators/sin-distribuidora.decorator';
import { AJUSTES_TECNICOS } from '../../distributor/technical-settings/technical-settings';
import { PlatformTechnicalSettingsService } from '../application/platform-technical-settings.service';
import {
  SetTechnicalSettingDto,
  TechnicalSettingDto,
  TechnicalSettingsResponseDto,
} from './dto/technical-settings.dto';

const CLAVES = AJUSTES_TECNICOS.map((a) => a.key);
const CUERPO_INVALIDO =
  'Falta `value`, no es un entero ni `null`, está fuera del rango del ajuste o no es múltiplo de su paso; o `reason` con menos de 5 o más de 500 caracteres';
const AJUSTE_DESCONOCIDO = 'El ajuste no existe (`TECHNICAL_SETTING_UNKNOWN`)';

/**
 * Ajustes técnicos de los procesos: cada cuánto corren y cuánto toman por vez.
 * Cambian costo y carga del servidor, por eso son de la plataforma. Sólo el
 * administrador general; ninguna empresa los ve ni los cambia por la v3.
 */
@ApiTags('Platform')
@Auth(RoleType.SUPER_ADMIN)
@SinDistribuidora()
@Controller({ path: 'platform/technical-settings', version: '3' })
export class PlatformTechnicalSettingsController {
  constructor(private readonly settings: PlatformTechnicalSettingsService) {}

  @Get()
  @ApiOperation({
    summary: 'Ajustes técnicos de los procesos',
    description:
      'Cada ajuste con su rango, su valor de fábrica, el general que fijó la plataforma y las empresas con uno propio. En cada empresa rige su excepción; si no tiene, el general; y si no hay, el de fábrica.',
  })
  @ApiOkResponse({ type: TechnicalSettingsResponseDto })
  list(): Promise<TechnicalSettingsResponseDto> {
    return this.settings.listar();
  }

  @Put(':key')
  @ApiOperation({
    summary: 'Cambiar el valor general de un ajuste técnico',
    description:
      'Alcanza a todas las empresas sin valor propio y rige desde el ciclo siguiente de cada proceso. `value: null` vuelve al de fábrica.',
  })
  @ApiParam({ name: 'key', enum: CLAVES })
  @ApiOkResponse({ type: TechnicalSettingDto })
  @ApiBadRequestResponse({ description: CUERPO_INVALIDO })
  @ApiNotFoundResponse({ description: AJUSTE_DESCONOCIDO })
  setGlobal(
    @Param('key') key: string,
    @Body() dto: SetTechnicalSettingDto,
    @CurrentUser('user_id') actorUserId: string,
  ): Promise<TechnicalSettingDto> {
    return this.settings.fijarGeneral(key, dto, actorUserId);
  }

  @Put(':key/companies/:distributorId')
  @ApiOperation({
    summary: 'Cambiar un ajuste técnico en una empresa',
    description:
      'Le pone un valor propio a esa empresa, sin tocar a las demás. `value: null` se lo quita y vuelve a seguir el general.',
  })
  @ApiParam({ name: 'key', enum: CLAVES })
  @ApiOkResponse({ type: TechnicalSettingDto })
  @ApiBadRequestResponse({
    description: `${CUERPO_INVALIDO}; o el identificador de la empresa no es un UUID`,
  })
  @ApiNotFoundResponse({
    description: `${AJUSTE_DESCONOCIDO}, o la empresa no existe o está dada de baja`,
  })
  setForCompany(
    @Param('key') key: string,
    @Param('distributorId', ParseUUIDPipe) distributorId: string,
    @Body() dto: SetTechnicalSettingDto,
    @CurrentUser('user_id') actorUserId: string,
  ): Promise<TechnicalSettingDto> {
    return this.settings.fijarDeLaEmpresa(key, distributorId, dto, actorUserId);
  }
}
