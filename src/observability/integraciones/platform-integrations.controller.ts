import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { RoleType } from '../../common/constants/role-type.enum';
import { Auth } from '../../common/decorators/auth.decorator';
import { SinDistribuidora } from '../../common/decorators/sin-distribuidora.decorator';
import { ConsultasDeIntegraciones } from './consultas-de-integraciones';
import {
  CompanyIntegrationsDto,
  IntegrationDetailDto,
  IntegrationEventsResponseDto,
  IntegrationProbeResultDto,
  IntegrationRangeQueryDto,
  IntegrationsResponseDto,
  QueryIntegrationEventsDto,
} from './dto/integraciones.dto';
import { INTEGRACIONES, type Integracion } from './integraciones';
import { ParseIntegracionPipe } from './parse-integracion.pipe';
import { SondeoDeIntegraciones } from './sondeo/sondeo-de-integraciones';

const INTEGRACION_INVALIDA =
  'Servicio externo que no existe (`INTEGRATION_UNKNOWN`)';
const RANGO_INVALIDO =
  '`from` o `to` que no son fechas ISO 8601; `distributorId` que no es un UUID; rango al revés o de más de 31 días (`INVALID_RANGE`)';

/**
 * Los servicios externos vistos desde la plataforma (DISENO-OBSERVABILIDAD
 * §7.3, API v3): el estado de cada uno, su serie, su bitácora y el sondeo
 * manual. Sólo el administrador general, alcance `plataforma`: nunca lleva
 * claves ni datos personales (todo texto sale saneado).
 */
@ApiTags('Platform')
@Auth(RoleType.SUPER_ADMIN)
@SinDistribuidora()
@Controller({ path: 'platform/system/integrations', version: '3' })
export class PlatformIntegrationsController {
  constructor(
    private readonly consultas: ConsultasDeIntegraciones,
    private readonly sondeo: SondeoDeIntegraciones,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Estado de los servicios externos',
    description:
      'Una fila por servicio (Mercado Pago, Firebase, notificaciones push, S3, OSRM, Resend, lector de documentos, Redis y Postgres) con su `state` (`ok`, `degraded`, `down`, `unknown` o `not_configured`), última llamada buena, última falla, llamadas, tasa de error, p95 y fallbacks de los últimos 15 minutos y cuántas empresas tuvieron errores. Una credencial de Mercado Pago rechazada a UNA empresa no cambia el estado global.',
  })
  @ApiOkResponse({ type: IntegrationsResponseDto })
  async list(): Promise<IntegrationsResponseDto> {
    return { items: await this.consultas.resumen() };
  }

  @Get(':integration')
  @ApiOperation({
    summary: 'Serie de un servicio externo',
    description:
      'Llamadas, errores, plazos vencidos, fallbacks y credenciales rechazadas por operación, con demora media y p95 aproximado. Por hora, o por día si el rango pasa de 7 días (24 horas por omisión, hasta 31 días). Con `distributorId` sólo lo de esa empresa. En Mercado Pago y el lector de documentos trae también el desglose por empresa.',
  })
  @ApiParam({ name: 'integration', enum: INTEGRACIONES })
  @ApiOkResponse({ type: IntegrationDetailDto })
  @ApiBadRequestResponse({
    description: `${INTEGRACION_INVALIDA}; ${RANGO_INVALIDO}`,
  })
  detail(
    @Param('integration', ParseIntegracionPipe) integracion: Integracion,
    @Query() q: IntegrationRangeQueryDto,
  ): Promise<IntegrationDetailDto> {
    return this.consultas.detalle(integracion, q);
  }

  @Get(':integration/events')
  @ApiOperation({
    summary: 'Bitácora de un servicio externo',
    description:
      'Fallas, credenciales rechazadas, fallbacks, sondeos y, en Mercado Pago, los webhooks recibidos (con firma inválida, duplicados, ignorados y los que no se pudieron vincular a ninguna empresa). De lo más nuevo a lo más viejo. Cada texto sale saneado y recortado.',
  })
  @ApiParam({ name: 'integration', enum: INTEGRACIONES })
  @ApiOkResponse({ type: IntegrationEventsResponseDto })
  @ApiBadRequestResponse({
    description: `${INTEGRACION_INVALIDA}; \`outcome\` fuera de la lista; \`linked\` que no es booleano; \`limit\` fuera de 1 a 100 u \`offset\` negativo; ${RANGO_INVALIDO}`,
  })
  events(
    @Param('integration', ParseIntegracionPipe) integracion: Integracion,
    @Query() q: QueryIntegrationEventsDto,
  ): Promise<IntegrationEventsResponseDto> {
    return this.consultas.eventos(integracion, q);
  }

  @Post(':integration/probe')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Sondear un servicio externo ahora',
    description:
      'Sólo S3 (`HeadBucket`), OSRM (una tabla de dos puntos), Resend (listar dominios), Redis y Postgres. Responde con el resultado del sondeo y el estado resultante; el sondeo cuenta para la racha que dispara los avisos. Si falta la configuración no se llama a nadie (`configured: false`). Un sondeo por minuto y por servicio.',
  })
  @ApiParam({ name: 'integration', enum: INTEGRACIONES })
  @ApiOkResponse({ type: IntegrationProbeResultDto })
  @ApiBadRequestResponse({
    description: `${INTEGRACION_INVALIDA}; el servicio no tiene sondeo propio (\`INTEGRATION_NOT_PROBEABLE\`)`,
  })
  @ApiTooManyRequestsResponse({
    description:
      'Se sondeó hace menos de un minuto (`INTEGRATION_PROBE_COOLDOWN`)',
  })
  async probe(
    @Param('integration', ParseIntegracionPipe) integracion: Integracion,
  ): Promise<IntegrationProbeResultDto> {
    this.sondeo.exigirSondeable(integracion);
    await this.sondeo.reservarSondeoManual(integracion);
    const r = await this.sondeo.sondear(integracion);
    return {
      integration: r.integration,
      probedAt: new Date(),
      ok: r.ok,
      configured: r.configured,
      durationMs: r.durationMs,
      error: r.error,
      state: r.configured
        ? await this.consultas.estadoDe(integracion)
        : 'not_configured',
    };
  }
}

/**
 * Los servicios externos de UNA empresa (DISENO-OBSERVABILIDAD §7.3, API v3):
 * el estado de su cuenta de Mercado Pago y cuánto usó cada servicio. Nunca
 * credenciales, y sólo lo de esa empresa: nada de lo de otra aparece acá.
 */
@ApiTags('Platform')
@Auth(RoleType.SUPER_ADMIN)
@SinDistribuidora()
@Controller({ path: 'platform/companies', version: '3' })
export class PlatformCompanyIntegrationsController {
  constructor(private readonly consultas: ConsultasDeIntegraciones) {}

  @Get(':id/integrations')
  @ApiOperation({
    summary: 'Servicios externos de una empresa',
    description:
      'Si tiene cuenta propia de Mercado Pago, si Mercado Pago le rechazó la credencial en la última hora (`credentialStatus: rejected`, sin afectar al resto), cuándo se verificó, su último webhook, sus últimas fallas y cuánto usó cada servicio en 24 horas. Nunca devuelve tokens ni claves.',
  })
  @ApiParam({ name: 'id', description: 'Distributor UUID' })
  @ApiOkResponse({ type: CompanyIntegrationsDto })
  @ApiBadRequestResponse({
    description: 'El identificador de la empresa no es un UUID',
  })
  @ApiNotFoundResponse({
    description:
      'La empresa no existe o está dada de baja (`COMPANY_NOT_FOUND`)',
  })
  company(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<CompanyIntegrationsDto> {
    return this.consultas.deLaEmpresa(id);
  }
}
