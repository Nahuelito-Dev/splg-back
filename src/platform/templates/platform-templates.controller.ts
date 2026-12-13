import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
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
import { PermisoDePlataforma } from '../../common/permisos/catalogo-de-plataforma';
import {
  CreatePlatformTemplateDto,
  PlatformTemplateDto,
  PlatformTemplatePreviewDto,
  PlatformTemplatesQueryDto,
  PlatformTemplatesResponseDto,
  UpdatePlatformTemplateDto,
} from './dto/platform-template.dto';
import { PlatformTemplatesService } from './platform-templates.service';

const ID_INVALIDO = 'El identificador de la plantilla no es un UUID';
const NO_EXISTE =
  'La plantilla no existe o está dada de baja (`TEMPLATE_NOT_FOUND`)';
const CONTENIDO_INVALIDO =
  'el `payload` no cumple las reglas de su tipo (`TEMPLATE_INVALID`, con un mensaje por campo: `payload.items[0].price: …`)';

/**
 * Plantillas del alta guiada (catálogo, zonas de cobertura y parámetros de
 * procesos). Sólo el administrador general, alcance `plataforma`: no se leen
 * `X-Distributor` ni `X-Support-Session`, y ninguna empresa llega acá.
 */
@ApiTags('Platform')
@Auth(RoleType.SUPER_ADMIN)
@SinDistribuidora()
@Controller({ path: 'platform/templates', version: '3' })
export class PlatformTemplatesController {
  constructor(private readonly plantillas: PlatformTemplatesService) {}

  @Get()
  @PermisoDePlataforma('plataforma.empresas.ver')
  @ApiOperation({
    summary: 'Plantillas del alta guiada',
    description:
      'Por tipo y nombre. Sin `includeInactive`, sólo las activas (las que ofrece el alta). Las dadas de baja no aparecen.',
  })
  @ApiOkResponse({ type: PlatformTemplatesResponseDto })
  @ApiBadRequestResponse({
    description:
      '`kind` desconocido; `includeInactive` que no es `true` ni `false`; `limit` fuera de 1 a 100 u `offset` negativo o no entero',
  })
  listar(
    @Query() query: PlatformTemplatesQueryDto,
  ): Promise<PlatformTemplatesResponseDto> {
    return this.plantillas.listar(query);
  }

  @Post()
  @PermisoDePlataforma('plataforma.plantillas.gestionar')
  @ApiOperation({
    summary: 'Crear una plantilla',
    description:
      'El contenido se valida con las reglas del recurso que el alta va a crear (garrafa, zona o parámetros del proceso). Nace en la versión 1.',
  })
  @ApiCreatedResponse({ type: PlatformTemplateDto })
  @ApiBadRequestResponse({
    description: `Falta \`kind\`, \`name\` o \`payload\`; \`name\` o \`region\` con menos de 2 o más de 80 caracteres; un campo que no corresponde; o ${CONTENIDO_INVALIDO}`,
  })
  @ApiConflictResponse({
    description:
      'Ya hay una plantilla vigente de ese tipo con ese nombre (`TEMPLATE_NAME_TAKEN`)',
  })
  crear(
    @Body() dto: CreatePlatformTemplateDto,
    @CurrentUser('user_id') actorUserId: string,
  ): Promise<PlatformTemplateDto> {
    return this.plantillas.crear(dto, actorUserId);
  }

  @Get(':id')
  @PermisoDePlataforma('plataforma.empresas.ver')
  @ApiOperation({ summary: 'Una plantilla, con su contenido' })
  @ApiParam({ name: 'id', description: 'Template UUID' })
  @ApiOkResponse({ type: PlatformTemplateDto })
  @ApiBadRequestResponse({ description: ID_INVALIDO })
  @ApiNotFoundResponse({ description: NO_EXISTE })
  obtener(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<PlatformTemplateDto> {
    return this.plantillas.obtener(id);
  }

  @Get(':id/preview')
  @PermisoDePlataforma('plataforma.empresas.ver')
  @ApiOperation({
    summary: 'Vista previa de una plantilla',
    description:
      'Lo que el alta crearía: productos con su precio sugerido, zonas con su polígono o los parámetros que cambia de cada proceso (con el valor por omisión al lado).',
  })
  @ApiParam({ name: 'id', description: 'Template UUID' })
  @ApiOkResponse({ type: PlatformTemplatePreviewDto })
  @ApiBadRequestResponse({ description: ID_INVALIDO })
  @ApiNotFoundResponse({ description: NO_EXISTE })
  vistaPrevia(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<PlatformTemplatePreviewDto> {
    return this.plantillas.vistaPrevia(id);
  }

  @Patch(':id')
  @PermisoDePlataforma('plataforma.plantillas.gestionar')
  @ApiOperation({
    summary: 'Modificar una plantilla',
    description:
      'Cambia lo que viene y sube `version`. No cambia a ninguna empresa: lo que el alta copió es de cada una. `kind` no se cambia.',
  })
  @ApiParam({ name: 'id', description: 'Template UUID' })
  @ApiOkResponse({ type: PlatformTemplateDto })
  @ApiBadRequestResponse({
    description: `${ID_INVALIDO}; cuerpo sin ningún dato; \`name\` o \`region\` fuera de largo; un campo que no corresponde (también \`kind\`); o ${CONTENIDO_INVALIDO}`,
  })
  @ApiNotFoundResponse({ description: NO_EXISTE })
  @ApiConflictResponse({
    description:
      'Ya hay otra plantilla vigente de ese tipo con ese nombre (`TEMPLATE_NAME_TAKEN`)',
  })
  modificar(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePlatformTemplateDto,
    @CurrentUser('user_id') actorUserId: string,
  ): Promise<PlatformTemplateDto> {
    return this.plantillas.modificar(id, dto, actorUserId);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @PermisoDePlataforma('plataforma.plantillas.gestionar')
  @ApiOperation({
    summary: 'Dar de baja una plantilla',
    description:
      'Baja lógica: deja de listarse y de ofrecerse en el alta. Las empresas que se dieron de alta con ella no cambian y su registro del alta la sigue nombrando.',
  })
  @ApiParam({ name: 'id', description: 'Template UUID' })
  @ApiNoContentResponse({ description: 'Dada de baja' })
  @ApiBadRequestResponse({ description: ID_INVALIDO })
  @ApiNotFoundResponse({ description: NO_EXISTE })
  darDeBaja(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.plantillas.darDeBaja(id);
  }
}
