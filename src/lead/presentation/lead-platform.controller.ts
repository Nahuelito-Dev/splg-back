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
  Res,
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
  ApiProduces,
  ApiQuery,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { pipeline } from 'node:stream/promises';
import { RoleType } from '../../common/constants/role-type.enum';
import { Auth } from '../../common/decorators/auth.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { SinDistribuidora } from '../../common/decorators/sin-distribuidora.decorator';
import { SinTimeout } from '../../common/decorators/sin-timeout.decorator';
import { CABECERA_TOTAL } from '../../common/http/total';
import { PermisoDePlataforma } from '../../common/permisos/catalogo-de-plataforma';
import { ExportFormat } from '../../exports/export.types';
import { LeadCommandsService } from '../application/lead-commands.service';
import { LeadExportService } from '../application/lead-export.service';
import { LeadQueriesService } from '../application/lead-queries.service';
import {
  AddLeadNoteDto,
  ChangeLeadStatusDto,
  CreateLeadDto,
  QueryLeadEventsDto,
  QueryLeadExportDto,
  QueryLeadsDto,
  UpdateLeadDto,
} from './dto/lead-input.dto';
import {
  LeadAssigneeDto,
  LeadDetailDto,
  LeadEventDto,
  LeadEventListResponseDto,
  LeadListResponseDto,
  LeadOnboardingDraftDto,
} from './dto/lead-response.dto';
import { LeadMapper } from './lead.mapper';

const ID_INVALIDO = 'El id no es un UUID (`INVALID_ID`)';
const NO_EXISTE = 'No existe o está dado de baja (`LEAD_NOT_FOUND`)';

/**
 * Los leads de OrixTech (LEADS.md §3), API v3. Sólo el equipo de la plataforma
 * (administrador general), alcance `plataforma`: no son datos de ninguna
 * distribuidora, así que un admin de empresa recibe 403 y no se lee
 * `X-Distributor`.
 */
@ApiTags('Leads (plataforma)')
@Auth(RoleType.SUPER_ADMIN)
@SinDistribuidora()
@Controller({ path: 'platform/leads', version: '3' })
export class LeadPlatformController {
  constructor(
    private readonly consultas: LeadQueriesService,
    private readonly comandos: LeadCommandsService,
    private readonly exportes: LeadExportService,
  ) {}

  @Get()
  @PermisoDePlataforma('leads.ver')
  @ApiOperation({
    summary: 'Listado de leads',
    description:
      'Ordenado por última actividad (el más reciente primero). Filtros: `status` y `source` (uno o varios, separados por coma), `assignedTo` (`me`, `none` o un id), `q` (nombre, empresa, correo, teléfono o ciudad) y `from`/`to` (día de alta). `total` cuenta los que cumplen todos los filtros; `counts` cuenta por estado con los demás filtros, sin el de estado (para las pestañas).',
  })
  @ApiOkResponse({ type: LeadListResponseDto })
  @ApiBadRequestResponse({
    description:
      'Filtro inválido (estado, origen, responsable, fecha o `q` de más de 120 caracteres) o paginación fuera de rango',
  })
  listar(
    @Query() query: QueryLeadsDto,
    @CurrentUser('user_id') userId: string,
  ): Promise<LeadListResponseDto> {
    return this.consultas.listar(query, userId);
  }

  // Antes de `:id`: «assignees» no es un id.
  @Get('assignees')
  @PermisoDePlataforma('leads.ver')
  @ApiOperation({
    summary: 'A quién se le puede asignar un lead',
    description:
      'Los administradores generales activos (sin bloquear ni dar de baja), ordenados por nombre. Es la lista del selector de responsable.',
  })
  @ApiOkResponse({ type: [LeadAssigneeDto] })
  listarResponsables(): Promise<LeadAssigneeDto[]> {
    return this.consultas.responsables();
  }

  // Antes de `:id`: «export» no es un id.
  @Get('export')
  @PermisoDePlataforma('leads.ver')
  @SinTimeout()
  @ApiOperation({
    summary: 'Descargar los leads en CSV o Excel',
    description:
      'Los mismos filtros que el listado (sin paginación). El CSV usa `;` y coma decimal, con BOM UTF-8. El total de filas va en `X-Total-Count`.',
  })
  @ApiQuery({
    name: 'format',
    required: false,
    enum: ExportFormat,
    description: 'Por defecto `csv`',
  })
  @ApiProduces(
    'text/csv',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  )
  @ApiOkResponse({
    description:
      'El archivo, con `Content-Disposition: attachment; filename="leads-<AAAA-MM-DD>.<ext>"`',
  })
  @ApiBadRequestResponse({
    description:
      'Formato o filtros inválidos, o hay más filas que el tope (`EXPORT_MAX_ROWS`)',
  })
  async exportar(
    @Query() query: QueryLeadExportDto,
    @CurrentUser('user_id') userId: string,
    @Res() res: Response,
  ): Promise<void> {
    const corte = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) corte.abort();
    });
    const { format, ...filtros } = query;
    const exporte = await this.exportes.preparar(
      filtros,
      format ?? ExportFormat.CSV,
      userId,
      corte.signal,
    );
    res.status(HttpStatus.OK);
    res.setHeader('Content-Type', exporte.tipoDeContenido);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${exporte.nombreDeArchivo}"`,
    );
    res.setHeader(CABECERA_TOTAL, String(exporte.total));
    res.setHeader('Cache-Control', 'no-store');
    try {
      await pipeline(exporte.cuerpo, res);
    } catch {
      // Los encabezados ya salieron: se corta la conexión para que no pase por una descarga completa.
      res.destroy();
      res.req.socket?.destroy();
    }
  }

  @Post()
  @PermisoDePlataforma('leads.gestionar')
  @ApiOperation({
    summary: 'Alta manual de un lead',
    description:
      '`source` es `manual` (por omisión) o `whatsapp` si el contacto llegó por ahí y lo carga el equipo. Hace falta un correo o un teléfono; el teléfono se guarda en E.164. No genera aviso: lo carga el propio equipo.',
  })
  @ApiCreatedResponse({ type: LeadDetailDto })
  @ApiBadRequestResponse({
    description:
      'Datos inválidos, falta el correo o el teléfono (`LEAD_CONTACT_REQUIRED`) o el responsable no es del equipo (`LEAD_ASSIGNEE_INVALID`)',
  })
  async crear(
    @Body() dto: CreateLeadDto,
    @CurrentUser('user_id') userId: string,
  ): Promise<LeadDetailDto> {
    const id = await this.comandos.crear(dto, userId);
    return this.consultas.ficha(id);
  }

  @Get(':id')
  @PermisoDePlataforma('leads.ver')
  @ApiOperation({
    summary: 'Ficha de un lead',
    description:
      'Todos los campos, `formPayload` (lo que mandó, completo), `utm`, los repetidos por correo o teléfono y la empresa si ya es cliente.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: LeadDetailDto })
  @ApiBadRequestResponse({ description: ID_INVALIDO })
  @ApiNotFoundResponse({ description: NO_EXISTE })
  ficha(@Param('id', ParseUUIDPipe) id: string): Promise<LeadDetailDto> {
    return this.consultas.ficha(id);
  }

  @Get(':id/events')
  @PermisoDePlataforma('leads.ver')
  @ApiOperation({
    summary: 'Historial de un lead',
    description:
      'Paginado, del más reciente al más antiguo. Incluye estados, notas, asignaciones y formularios repetidos.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: LeadEventListResponseDto })
  @ApiBadRequestResponse({
    description: `${ID_INVALIDO}, o paginación fuera de rango`,
  })
  @ApiNotFoundResponse({ description: NO_EXISTE })
  historial(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: QueryLeadEventsDto,
  ): Promise<LeadEventListResponseDto> {
    return this.consultas.historial(id, query);
  }

  @Patch(':id')
  @PermisoDePlataforma('leads.gestionar')
  @ApiOperation({
    summary: 'Editar los datos de contacto y el responsable',
    description:
      'Lo que no viene queda como estaba; `null` borra el dato. No cambia el estado. Un lead cliente o descartado sólo admite notas.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: LeadDetailDto })
  @ApiBadRequestResponse({
    description: `${ID_INVALIDO}. Datos inválidos, el lead se quedaría sin correo ni teléfono (\`LEAD_CONTACT_REQUIRED\`) o el responsable no es del equipo (\`LEAD_ASSIGNEE_INVALID\`)`,
  })
  @ApiNotFoundResponse({ description: NO_EXISTE })
  @ApiConflictResponse({
    description:
      'El lead ya es cliente o está descartado (`LEAD_CLOSED_FOR_EDITING`)',
  })
  async actualizar(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateLeadDto,
    @CurrentUser('user_id') userId: string,
  ): Promise<LeadDetailDto> {
    await this.comandos.actualizar(id, dto, userId);
    return this.consultas.ficha(id);
  }

  @Post(':id/status')
  @HttpCode(HttpStatus.OK)
  @PermisoDePlataforma('leads.gestionar')
  @ApiOperation({
    summary: 'Cambiar el estado de un lead',
    description:
      'Avanza hacia adelante (de a un paso o saltando); no retrocede. `discarded` pide `discardReason` (y `discardNote` si es `other`); un descartado sólo se reabre a `in_review`, con `note`. `customer` no se pone a mano: lo marca la alta guiada de la empresa.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: LeadDetailDto })
  @ApiBadRequestResponse({ description: `${ID_INVALIDO}. Datos inválidos` })
  @ApiNotFoundResponse({ description: NO_EXISTE })
  @ApiConflictResponse({
    description:
      'Transición no permitida (`LEAD_STATUS_TRANSITION_INVALID`), el lead ya está en ese estado (`LEAD_STATUS_UNCHANGED`), `customer` a mano (`LEAD_CUSTOMER_NOT_MANUAL`) o el lead ya es cliente (`LEAD_CUSTOMER_IS_FINAL`)',
  })
  @ApiUnprocessableEntityResponse({
    description:
      'Falta el motivo del descarte (`LEAD_DISCARD_REASON_REQUIRED`), su explicación con el motivo «otro» (`LEAD_DISCARD_NOTE_REQUIRED`) o la nota al reabrir (`LEAD_REOPEN_NOTE_REQUIRED`)',
  })
  async cambiarEstado(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ChangeLeadStatusDto,
    @CurrentUser('user_id') userId: string,
  ): Promise<LeadDetailDto> {
    await this.comandos.cambiarEstado(id, dto, userId);
    return this.consultas.ficha(id);
  }

  @Post(':id/notes')
  @PermisoDePlataforma('leads.gestionar')
  @ApiOperation({
    summary: 'Agregar una nota interna',
    description:
      'Vale en cualquier estado, también en un lead cliente o descartado. Suma al historial y cuenta como actividad.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiCreatedResponse({ type: LeadEventDto })
  @ApiBadRequestResponse({
    description: `${ID_INVALIDO}. La nota está vacía o pasa de 2000 caracteres`,
  })
  @ApiNotFoundResponse({ description: NO_EXISTE })
  async agregarNota(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddLeadNoteDto,
    @CurrentUser('user_id') userId: string,
  ): Promise<LeadEventDto> {
    return LeadMapper.toEvent(await this.comandos.agregarNota(id, dto, userId));
  }

  @Get(':id/onboarding-draft')
  @PermisoDePlataforma('leads.ver')
  @ApiOperation({
    summary: 'Datos para dar de alta la empresa desde el lead',
    description:
      'Lo que precarga la alta guiada: empresa, ciudad, y correo, nombre y teléfono del primer administrador.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: LeadOnboardingDraftDto })
  @ApiBadRequestResponse({ description: ID_INVALIDO })
  @ApiNotFoundResponse({ description: NO_EXISTE })
  @ApiConflictResponse({
    description:
      'El lead ya es cliente o está descartado (`LEAD_NOT_CONVERTIBLE`)',
  })
  borrador(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<LeadOnboardingDraftDto> {
    return this.consultas.borradorDeAlta(id);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @PermisoDePlataforma('leads.gestionar')
  @ApiOperation({
    summary: 'Dar de baja un lead (spam)',
    description:
      'Baja lógica: el lead deja de aparecer y queda en la auditoría. Un lead que ya es cliente no se da de baja.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiNoContentResponse({ description: 'Dado de baja' })
  @ApiBadRequestResponse({ description: ID_INVALIDO })
  @ApiNotFoundResponse({ description: NO_EXISTE })
  @ApiConflictResponse({
    description: 'El lead ya es cliente (`LEAD_IS_CUSTOMER`)',
  })
  async darDeBaja(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.comandos.darDeBaja(id);
  }
}
