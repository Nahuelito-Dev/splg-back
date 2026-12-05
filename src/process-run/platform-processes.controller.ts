import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { RoleType } from '../common/constants/role-type.enum';
import { Auth } from '../common/decorators/auth.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { SinDistribuidora } from '../common/decorators/sin-distribuidora.decorator';
import { ControlDeProcesos } from './control/control-de-procesos.service';
import {
  PauseProcessDto,
  ProcessControlResponseDto,
  ResumeProcessQueryDto,
  RunAcceptedResponseDto,
  RunProcessDto,
} from './control/dto/process-control.dto';
import { ProcessName } from './domain/process-catalog';
import {
  ProcessCompaniesResponseDto,
  ProcessDetailResponseDto,
  QueryProcessCompaniesDto,
  QueryRunCompaniesDto,
  RunCompaniesResponseDto,
} from './dto/process-monitor.dto';
import { ParseProcessPipe } from './parse-process.pipe';
import { MonitorDeProcesos } from './por-empresa/monitor-de-procesos.service';

const PROCESO_INVALIDO = 'Proceso que no existe (`PROCESS_UNKNOWN`)';
const EMPRESA_INEXISTENTE =
  'La empresa no existe o está dada de baja (`COMPANY_NOT_FOUND`)';

/**
 * Un proceso automático visto y operado desde la plataforma
 * (DISENO-OBSERVABILIDAD §7.1, API v3): su ficha, su estado en cada empresa y
 * las acciones (pausar, reanudar, correr ahora, reintentar una empresa, cerrar
 * su cortacircuito). Sólo el administrador general, alcance `plataforma`
 * (también en una sesión de soporte): la empresa sale del cuerpo o de la ruta,
 * nunca de `X-Distributor`. Cada acción queda en la actividad de la plataforma.
 */
@ApiTags('Platform')
@Auth(RoleType.SUPER_ADMIN)
@SinDistribuidora()
@Controller({ path: 'platform/processes', version: '3' })
export class PlatformProcessesController {
  constructor(
    private readonly monitor: MonitorDeProcesos,
    private readonly control: ControlDeProcesos,
  ) {}

  @Get(':process')
  @ApiOperation({
    summary: 'Ficha de un proceso automático',
    description:
      'Datos del catálogo (título, módulo, período, si se puede correr a mano y pausar), salud de la corrida global, la pausa vigente, cuántas empresas están en pausa o con el cortacircuito abierto, SLO de 7 y 30 días (éxito, puntualidad y margen de fallas), la serie diaria de 30 días (corridas por estado, p95 y máximo de duración) y las últimas 20 corridas.',
  })
  @ApiParam({ name: 'process', enum: ProcessName })
  @ApiOkResponse({ type: ProcessDetailResponseDto })
  @ApiBadRequestResponse({ description: PROCESO_INVALIDO })
  ficha(
    @Param('process', ParseProcessPipe) proceso: ProcessName,
  ): Promise<ProcessDetailResponseDto> {
    return this.monitor.ficha(proceso);
  }

  @Get(':process/companies')
  @ApiOperation({
    summary: 'El proceso en cada empresa',
    description:
      'Una fila por empresa vigente: lo que se muestra (`state`: en pausa, cortacircuito abierto, resultado de la última corrida o `never`), última corrida, última buena, última falla con su error saneado, fallas seguidas, hasta cuándo queda abierto el cortacircuito, la pausa de la empresa y si tiene el módulo habilitado y encendido. Primero las que fallan. Una empresa nunca ve esto: es de la plataforma.',
  })
  @ApiParam({ name: 'process', enum: ProcessName })
  @ApiOkResponse({ type: ProcessCompaniesResponseDto })
  @ApiBadRequestResponse({
    description: `${PROCESO_INVALIDO}; \`status\` fuera de la lista; \`limit\` fuera de 1 a 100 u \`offset\` negativo`,
  })
  empresas(
    @Param('process', ParseProcessPipe) proceso: ProcessName,
    @Query() q: QueryProcessCompaniesDto,
  ): Promise<ProcessCompaniesResponseDto> {
    return this.monitor.empresas(proceso, q);
  }

  @Post(':process/run')
  @HttpCode(202)
  @ApiOperation({
    summary: 'Correr un proceso ahora o reintentar una empresa',
    description:
      'Arranca el proceso en segundo plano por el mismo camino que su tarea programada (mismo cerrojo y mismo registro) y responde con el id de la corrida, que queda con disparo `manual`, quién la pidió y la traza del pedido. Con `distributorId` corre sólo esa empresa, sin mirar su cortacircuito (si sale bien, lo cierra), y la corrida queda a nombre de esa empresa. Entre dos pedidos del mismo proceso tiene que pasar un minuto.',
  })
  @ApiParam({ name: 'process', enum: ProcessName })
  @ApiAcceptedResponse({ type: RunAcceptedResponseDto })
  @ApiBadRequestResponse({
    description: `${PROCESO_INVALIDO}; \`distributorId\` que no es un UUID; motivo de más de 300 caracteres; el proceso no se corre a mano, o no por empresa (\`PROCESS_NOT_RUNNABLE\`)`,
  })
  @ApiNotFoundResponse({ description: EMPRESA_INEXISTENTE })
  @ApiConflictResponse({
    description:
      'Ya hay una corrida en curso (`PROCESS_ALREADY_RUNNING`); el proceso o la empresa están en pausa (`PROCESS_PAUSED`); la empresa no tiene el módulo del proceso (`MODULE_DISABLED_FOR_COMPANY`)',
  })
  @ApiTooManyRequestsResponse({
    description: 'Se pidió hace menos de un minuto (`PROCESS_RUN_COOLDOWN`)',
  })
  correr(
    @Param('process', ParseProcessPipe) proceso: ProcessName,
    @Body() dto: RunProcessDto,
    @CurrentUser('user_id') actorUserId: string,
  ): Promise<RunAcceptedResponseDto> {
    return this.control.correr(
      proceso,
      dto.distributorId ?? null,
      actorUserId,
      dto.reason ?? null,
    );
  }

  @Put(':process/pause')
  @ApiOperation({
    summary: 'Pausar un proceso o una empresa',
    description:
      'Sin `distributorId` pausa el proceso entero: sus corridas quedan salteadas (`skipped`, con `paused` en los contadores) y no se avisa atraso. Con `distributorId` pausa sólo esa empresa: queda `paused` en cada corrida y las demás siguen. Si ya estaba en pausa, reemplaza motivo, mensaje y vencimiento. El motivo es interno; a la empresa sólo le llega `publicMessage`. Con `until`, se levanta sola a esa hora. Queda en la auditoría.',
  })
  @ApiParam({ name: 'process', enum: ProcessName })
  @ApiOkResponse({ type: ProcessControlResponseDto })
  @ApiBadRequestResponse({
    description: `${PROCESO_INVALIDO}; motivo de menos de 10 o más de 300 caracteres; mensaje para la empresa vacío o de más de 200; \`until\` que no es una fecha ISO 8601 o que ya pasó (\`PAUSE_UNTIL_NOT_FUTURE\`); \`distributorId\` que no es un UUID; proceso de la plataforma, o que no se pausa por empresa (\`PROCESS_NOT_PAUSABLE\`)`,
  })
  @ApiNotFoundResponse({ description: EMPRESA_INEXISTENTE })
  pausar(
    @Param('process', ParseProcessPipe) proceso: ProcessName,
    @Body() dto: PauseProcessDto,
    @CurrentUser('user_id') actorUserId: string,
  ): Promise<ProcessControlResponseDto> {
    return this.control.pausar(proceso, dto, actorUserId);
  }

  @Delete(':process/pause')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Reanudar un proceso o una empresa',
    description:
      'Levanta la pausa del proceso entero o, con `distributorId`, la de esa empresa. La pausa no se borra: queda dada de baja en la auditoría.',
  })
  @ApiParam({ name: 'process', enum: ProcessName })
  @ApiNoContentResponse({ description: 'Reanudado' })
  @ApiBadRequestResponse({
    description: `${PROCESO_INVALIDO}; \`distributorId\` que no es un UUID`,
  })
  @ApiNotFoundResponse({
    description: 'No estaba en pausa (`PROCESS_NOT_PAUSED`)',
  })
  async reanudar(
    @Param('process', ParseProcessPipe) proceso: ProcessName,
    @Query() q: ResumeProcessQueryDto,
    @CurrentUser('user_id') actorUserId: string,
  ): Promise<void> {
    await this.control.reanudar(proceso, q.distributorId ?? null, actorUserId);
  }

  @Post(':process/companies/:distributorId/circuit/reset')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Cerrar el cortacircuito de una empresa',
    description:
      'Tras tres fallas seguidas el proceso saltea a la empresa con espera creciente. Esto borra esa espera: la próxima corrida la vuelve a intentar.',
  })
  @ApiParam({ name: 'process', enum: ProcessName })
  @ApiParam({ name: 'distributorId', description: 'Distributor UUID' })
  @ApiNoContentResponse({ description: 'Cortacircuito cerrado' })
  @ApiBadRequestResponse({
    description: `${PROCESO_INVALIDO}; empresa que no es un UUID`,
  })
  @ApiNotFoundResponse({
    description:
      'Esa empresa no tiene el cortacircuito abierto en ese proceso (`CIRCUIT_NOT_OPEN`)',
  })
  async cerrarCircuito(
    @Param('process', ParseProcessPipe) proceso: ProcessName,
    @Param('distributorId', ParseUUIDPipe) distributorId: string,
  ): Promise<void> {
    await this.control.cerrarCircuito(proceso, distributorId);
  }
}

/**
 * Las empresas de una corrida (monitor O2, API v3). El historial y el detalle
 * de la corrida siguen en `/v2/process-runs`.
 */
@ApiTags('Procesos automáticos · Monitoreo')
@Auth(RoleType.SUPER_ADMIN)
@SinDistribuidora()
@Controller({ path: 'process-runs', version: '3' })
export class ProcessRunCompaniesController {
  constructor(private readonly monitor: MonitorDeProcesos) {}

  @Get(':runId/companies')
  @ApiOperation({
    summary: 'Las empresas de una corrida',
    description:
      'Qué pasó con cada empresa que la corrida recorrió: `ok`, `partial`, `failed` o `timeout` (con su error saneado), `locked` (otra instancia la estaba procesando), `circuit_open` (salteada por fallas seguidas) o `paused`. Trae duración y contadores de cada una. Las salteadas por módulo o estado no tienen fila: sólo suman en `companies.skipped` del detalle (`GET /v2/process-runs/{runId}`). En los procesos de alta frecuencia las `ok` sólo quedan en las corridas registradas. Sólo el administrador general.',
  })
  @ApiOkResponse({ type: RunCompaniesResponseDto })
  @ApiBadRequestResponse({
    description:
      '`runId` que no es un UUID (`INVALID_ID`) o `status` fuera de la lista',
  })
  @ApiNotFoundResponse({
    description:
      'No existe esa corrida o ya se depuró por antigüedad (`PROCESS_RUN_NOT_FOUND`)',
  })
  empresas(
    @Param('runId', ParseUUIDPipe) runId: string,
    @Query() q: QueryRunCompaniesDto,
  ): Promise<RunCompaniesResponseDto> {
    return this.monitor.empresasDeLaCorrida(runId, q.status);
  }
}
