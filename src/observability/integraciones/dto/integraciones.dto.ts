import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import { ESTADOS_DE_INTEGRACION } from '../estado-de-integracion';
import {
  INTEGRACIONES,
  RESULTADOS_DE_EVENTO,
  TIPOS_DE_EVENTO,
} from '../integraciones';

export class IntegrationSummaryDto {
  @ApiProperty({ enum: INTEGRACIONES, example: 'osrm' })
  integration!: string;

  @ApiProperty({ example: 'Cálculo de rutas (OSRM)' })
  label!: string;

  @ApiProperty({
    enum: ESTADOS_DE_INTEGRACION,
    description:
      '`not_configured` si falta la configuración; `unknown` sin llamadas ni sondeo; `down` si el último sondeo falló o la tasa de error llega al 50 % con al menos 5 llamadas; `degraded` con 10 % de error, un p95 sobre el umbral o algún fallback; si no, `ok`. Se mide sobre los últimos 15 minutos. La credencial rechazada de UNA empresa no cambia el estado global.',
  })
  state!: string;

  @ApiProperty({
    description: 'Si tiene sondeo propio (`POST …/{integration}/probe`)',
  })
  probeable!: boolean;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lastOkAt!: Date | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lastErrorAt!: Date | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Qué falló por última vez, saneado (sin claves ni datos personales)',
  })
  lastError!: string | null;

  @ApiProperty({
    example: 120,
    description: 'Llamadas de los últimos 15 minutos',
  })
  calls15m!: number;

  @ApiProperty({
    example: 0.02,
    description: 'Fallas / llamadas de los últimos 15 minutos (de 0 a 1)',
  })
  errorRate15m!: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 420,
    description:
      'p95 aproximado con el histograma de demora, en ms; `null` sin llamadas',
  })
  p95Ms15m!: number | null;

  @ApiProperty({
    example: 0,
    description: 'Veces que el adaptador cayó a su plan B (OSRM → línea recta)',
  })
  fallbacks15m!: number;

  @ApiProperty({
    example: 0,
    description: 'Empresas con errores en la ventana',
  })
  companiesWithErrors!: number;
}

export class IntegrationsResponseDto {
  @ApiProperty({ type: IntegrationSummaryDto, isArray: true })
  items!: IntegrationSummaryDto[];
}

/** Rango de fechas de las consultas de series y de bitácora. */
export class IntegrationRangeQueryDto {
  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    description: 'Desde (ISO 8601). Por omisión, 24 horas antes de `to`',
  })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    description: 'Hasta (ISO 8601). Por omisión, ahora',
  })
  @IsOptional()
  @IsDateString()
  to?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Sólo lo de esa empresa',
  })
  @IsOptional()
  @IsUUID()
  distributorId?: string;
}

export class IntegrationSeriesPointDto {
  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'Inicio de la hora o del día (UTC)',
  })
  bucket!: Date;

  @ApiProperty({ example: 'table' })
  operation!: string;

  @ApiProperty()
  calls!: number;

  @ApiProperty()
  errors!: number;

  @ApiProperty()
  timeouts!: number;

  @ApiProperty()
  fallbacks!: number;

  @ApiProperty({ description: 'Credenciales rechazadas' })
  rejected!: number;

  @ApiProperty({ type: Number, nullable: true })
  avgMs!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  p95Ms!: number | null;
}

export class IntegrationCompanyDto {
  @ApiProperty({ format: 'uuid' })
  distributorId!: string;

  @ApiProperty({ type: String, nullable: true })
  name!: string | null;

  @ApiProperty()
  calls!: number;

  @ApiProperty()
  errors!: number;

  @ApiProperty()
  timeouts!: number;

  @ApiProperty()
  fallbacks!: number;

  @ApiProperty({ description: 'Credenciales rechazadas de esa empresa' })
  rejected!: number;

  @ApiProperty({ type: Number, nullable: true })
  p95Ms!: number | null;
}

export class IntegrationDetailDto {
  @ApiProperty({ enum: INTEGRACIONES })
  integration!: string;

  @ApiProperty()
  label!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  from!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  to!: Date;

  @ApiProperty({
    enum: ['hour', 'day'],
    description: 'Por hora; por día si el rango pasa de 7 días',
  })
  granularity!: string;

  @ApiProperty({ type: IntegrationSeriesPointDto, isArray: true })
  series!: IntegrationSeriesPointDto[];

  @ApiProperty({
    type: IntegrationCompanyDto,
    isArray: true,
    description:
      'Por empresa. Sólo en Mercado Pago y en el lector de documentos; vacío en las demás',
  })
  byCompany!: IntegrationCompanyDto[];
}

export class QueryIntegrationEventsDto extends IntegrationRangeQueryDto {
  @ApiPropertyOptional({ enum: RESULTADOS_DE_EVENTO })
  @IsOptional()
  @IsIn(RESULTADOS_DE_EVENTO)
  outcome?: string;

  @ApiPropertyOptional({
    description:
      '`false`: los eventos que no se pudieron vincular a ninguna empresa (p. ej. un webhook con firma que no coincide con ninguna cuenta)',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  linked?: boolean;

  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 50;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset: number = 0;
}

export class IntegrationEventDto {
  @ApiProperty({ format: 'uuid' })
  eventId!: string;

  @ApiProperty({ enum: INTEGRACIONES })
  integration!: string;

  @ApiProperty({ example: 'payment_get' })
  operation!: string;

  @ApiProperty({ enum: TIPOS_DE_EVENTO })
  kind!: string;

  @ApiProperty({ enum: RESULTADOS_DE_EVENTO })
  outcome!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  distributorId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  distributorName!: string | null;

  @ApiProperty({
    description: '`false`: no se pudo vincular a ninguna empresa',
  })
  linked!: boolean;

  @ApiProperty({ type: Number, nullable: true })
  httpStatus!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  durationMs!: number | null;

  @ApiProperty({ type: String, nullable: true, example: 'payment' })
  refType!: string | null;

  @ApiProperty({ type: String, nullable: true })
  refId!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Saneado, hasta 300 caracteres',
  })
  error!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Lo que contestó el proveedor, saneado, hasta 1000 caracteres; sólo en las fallas',
  })
  responseExcerpt!: string | null;

  @ApiProperty({ type: String, nullable: true })
  traceId!: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;
}

export class IntegrationEventsResponseDto {
  @ApiProperty({ type: IntegrationEventDto, isArray: true })
  items!: IntegrationEventDto[];

  @ApiProperty({ description: 'Eventos que cumplen el filtro' })
  total!: number;

  @ApiProperty()
  limit!: number;

  @ApiProperty()
  offset!: number;
}

export class IntegrationProbeResultDto {
  @ApiProperty({ enum: INTEGRACIONES })
  integration!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  probedAt!: Date;

  @ApiProperty({
    description:
      '`false` si el sondeo falló o si la integración no está configurada (mirá `configured`)',
  })
  ok!: boolean;

  @ApiProperty({
    description: '`false`: falta la configuración y no se llamó a nadie',
  })
  configured!: boolean;

  @ApiProperty({ type: Number, nullable: true })
  durationMs!: number | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Qué falló, saneado',
  })
  error!: string | null;

  @ApiProperty({ enum: ESTADOS_DE_INTEGRACION })
  state!: string;
}

export class CompanyMercadoPagoDto {
  @ApiProperty({
    description: 'Si la empresa cargó su cuenta propia de Mercado Pago',
  })
  configured!: boolean;

  @ApiProperty({
    enum: ['ok', 'rejected', 'not_configured'],
    description:
      '`rejected`: Mercado Pago rechazó la credencial de esta empresa en la última hora. No afecta el estado global ni el de otras empresas',
  })
  credentialStatus!: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'Cuándo Mercado Pago aceptó por última vez la credencial',
  })
  verifiedAt!: Date | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lastWebhookAt!: Date | null;

  @ApiProperty({ type: String, nullable: true, enum: RESULTADOS_DE_EVENTO })
  lastWebhookOutcome!: string | null;

  @ApiProperty({
    type: IntegrationEventDto,
    isArray: true,
    description: 'Hasta 10 fallas recientes de ESTA empresa',
  })
  recentErrors!: IntegrationEventDto[];
}

export class CompanyIntegrationUsageDto {
  @ApiProperty({ enum: INTEGRACIONES })
  integration!: string;

  @ApiProperty()
  label!: string;

  @ApiProperty({ description: 'Llamadas de las últimas 24 horas' })
  calls24h!: number;

  @ApiProperty({
    description: 'Errores y plazos vencidos de las últimas 24 horas',
  })
  errors24h!: number;

  @ApiProperty({
    description: 'Credenciales rechazadas de las últimas 24 horas',
  })
  rejected24h!: number;
}

export class CompanyIntegrationsDto {
  @ApiProperty({ format: 'uuid' })
  distributorId!: string;

  @ApiProperty({ type: CompanyMercadoPagoDto })
  mercadopago!: CompanyMercadoPagoDto;

  @ApiProperty({
    type: CompanyIntegrationUsageDto,
    isArray: true,
    description:
      'Cuánto usó esta empresa cada servicio en las últimas 24 horas (sólo los que usó)',
  })
  usage!: CompanyIntegrationUsageDto[];
}
