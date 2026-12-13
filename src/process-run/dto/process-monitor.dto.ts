import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import { MODULOS } from '../../platform/modules/catalogo-de-modulos';
import { ProcessControlResponseDto } from '../control/dto/process-control.dto';
import {
  ProcessHealth,
  ProcessName,
  ProcessRunStatus,
} from '../domain/process-catalog';
import { ProcessCompanyStatus } from '../por-empresa/entities/process-run-company.entity';
import { ProcessRunResponseDto } from './process-run-response.dto';

/** Estado que la matriz muestra de un proceso en una empresa. */
export const ESTADOS_EN_LA_MATRIZ = [
  'ok',
  'partial',
  'failed',
  'timeout',
  'circuit_open',
  'paused',
  'never',
] as const;
export type EstadoEnLaMatriz = (typeof ESTADOS_EN_LA_MATRIZ)[number];

export class ProcessSloTargetDto {
  @ApiProperty({ example: 0.99, description: 'Objetivo de éxito' })
  success!: number;

  @ApiProperty({ example: 0.98, description: 'Objetivo de puntualidad' })
  punctuality!: number;
}

/** SLO simple del proceso (§8.1), medido sobre sus corridas globales. */
export class ProcessSloDto {
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 0.997,
    description:
      'Éxito de 7 días: (ok + partial) / corridas terminadas sin contar las salteadas. `null` sin corridas',
  })
  success7d!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 0.99,
    description:
      'Puntualidad de 7 días: ventanas del período en que arrancó al menos una corrida / ventanas esperadas. `null` sin corridas',
  })
  punctuality7d!: number | null;

  @ApiProperty({ type: ProcessSloTargetDto })
  target!: ProcessSloTargetDto;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 0.7,
    description:
      'Cuánto queda del margen de fallas de la semana (1 = intacto, 0 = agotado). `null` sin corridas',
  })
  budgetLeft!: number | null;
}

export class ProcessTrendPointDto {
  @ApiProperty({ example: '2026-12-01', description: 'Día argentino' })
  day!: string;

  @ApiProperty({ example: 24, description: 'Corridas ok o parciales' })
  ok!: number;

  @ApiProperty({ example: 0 })
  failed!: number;
}

export class ProcessSeriesPointDto extends ProcessTrendPointDto {
  @ApiProperty({ example: 24 })
  runs!: number;

  @ApiProperty({ example: 1 })
  partial!: number;

  @ApiProperty({ example: 0 })
  skipped!: number;

  @ApiProperty({ type: Number, nullable: true, example: 812 })
  p95Ms!: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1530 })
  maxMs!: number | null;
}

export class ProcessSloDetailDto extends ProcessSloDto {
  @ApiProperty({ type: Number, nullable: true })
  success30d!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  punctuality30d!: number | null;
}

/** Ficha de un proceso (`GET /v3/platform/processes/:process`). */
export class ProcessDetailResponseDto {
  @ApiProperty({ enum: ProcessName })
  process!: ProcessName;

  @ApiProperty({ example: 'Recupero de envases' })
  title!: string;

  @ApiProperty({ type: String, nullable: true, example: 'M5' })
  module!: string | null;

  @ApiProperty({
    type: String,
    enum: MODULOS,
    nullable: true,
    description: 'Módulo de la plataforma al que pertenece; `null` = núcleo',
  })
  moduleKey!: string | null;

  @ApiProperty({ example: 3600, description: 'Cada cuánto corre su cron' })
  periodSeconds!: number;

  @ApiProperty({
    example: 3600,
    description: 'Cada cuánto se espera ver una corrida registrada',
  })
  expectedEverySeconds!: number;

  @ApiProperty({
    enum: ['global', 'empresa', 'no'],
    description:
      'Si se puede correr a mano: entero (`global`), entero o una empresa (`empresa`) o no',
  })
  manualRun!: 'global' | 'empresa' | 'no';

  @ApiProperty({ description: 'Si se puede pausar' })
  pausable!: boolean;

  @ApiProperty({
    description:
      'Si recorre las empresas una por una (tiene matriz, pausa por empresa y cortacircuito)',
  })
  perCompany!: boolean;

  @ApiProperty({
    enum: ProcessHealth,
    description: 'Salud de la corrida global',
  })
  health!: ProcessHealth;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lastRunAt!: Date | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lastOkAt!: Date | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  nextExpectedAt!: Date | null;

  @ApiProperty({
    type: ProcessControlResponseDto,
    nullable: true,
    description: 'La pausa del proceso entero, si rige',
  })
  control!: ProcessControlResponseDto | null;

  @ApiProperty({ example: 1, description: 'Empresas con el proceso en pausa' })
  pausedCompanies!: number;

  @ApiProperty({
    example: 0,
    description: 'Empresas con el cortacircuito abierto ahora',
  })
  openCircuits!: number;

  @ApiProperty({ type: ProcessSloDetailDto })
  slo!: ProcessSloDetailDto;

  @ApiProperty({
    type: [ProcessSeriesPointDto],
    description: 'Los últimos 30 días argentinos, del más viejo al más nuevo',
  })
  series30d!: ProcessSeriesPointDto[];

  @ApiProperty({
    type: [ProcessRunResponseDto],
    description: 'Las últimas 20 corridas',
  })
  lastRuns!: ProcessRunResponseDto[];

  @ApiProperty({ type: String, format: 'date-time' })
  generatedAt!: Date;
}

export class QueryProcessCompaniesDto {
  @ApiPropertyOptional({ enum: ESTADOS_EN_LA_MATRIZ })
  @IsOptional()
  @IsIn(ESTADOS_EN_LA_MATRIZ)
  status?: EstadoEnLaMatriz;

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

export class ProcessCompanyPauseDto {
  @ApiProperty({ description: 'Motivo interno de la plataforma' })
  reason!: string;

  @ApiProperty({ type: String, nullable: true })
  publicMessage!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  until!: Date | null;
}

/** Un proceso en una empresa (fila de la matriz). */
export class ProcessCompanyRowDto {
  @ApiProperty({ format: 'uuid' })
  distributorId!: string;

  @ApiProperty({ example: 'Distribuidora Demo' })
  name!: string;

  @ApiProperty({ example: 'active', description: 'Estado de la empresa' })
  companyStatus!: string;

  @ApiProperty({
    type: Boolean,
    nullable: true,
    description:
      'Si la plataforma le habilitó el módulo del proceso; `null` si el proceso es del núcleo',
  })
  moduleEnabled!: boolean | null;

  @ApiProperty({
    type: Boolean,
    nullable: true,
    description:
      'Si la empresa lo tiene encendido; `null` si el módulo no tiene interruptor de la empresa o el proceso es del núcleo',
  })
  moduleOn!: boolean | null;

  @ApiProperty({
    enum: ESTADOS_EN_LA_MATRIZ,
    description:
      'Lo que se muestra: `paused` si la empresa está en pausa, `circuit_open` si su cortacircuito sigue abierto, si no el resultado de la última vez que el proceso corrió para ella, o `never`',
  })
  state!: EstadoEnLaMatriz;

  @ApiProperty({
    enum: ProcessCompanyStatus,
    nullable: true,
    description:
      'Resultado de la última vez que el proceso corrió para la empresa (`ok`, `partial`, `failed`, `timeout`). Los tics en que no corrió (en pausa, cortacircuito abierto u ocupada por otra instancia) no lo cambian',
  })
  lastStatus!: ProcessCompanyStatus | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lastRunAt!: Date | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lastOkAt!: Date | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lastFailureAt!: Date | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Error saneado de la última falla',
  })
  lastError!: string | null;

  @ApiProperty({ example: 0 })
  consecutiveFailures!: number;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'Hasta cuándo se saltea la empresa (cortacircuito abierto)',
  })
  circuitOpenUntil!: Date | null;

  @ApiProperty({ type: ProcessCompanyPauseDto, nullable: true })
  pause!: ProcessCompanyPauseDto | null;
}

export class ProcessCompaniesResponseDto {
  @ApiProperty({ type: [ProcessCompanyRowDto] })
  items!: ProcessCompanyRowDto[];

  @ApiProperty({ example: 4 })
  total!: number;

  @ApiProperty({ type: String, format: 'date-time' })
  generatedAt!: Date;
}

export class QueryRunCompaniesDto {
  @ApiPropertyOptional({ enum: ProcessCompanyStatus })
  @IsOptional()
  @IsEnum(ProcessCompanyStatus)
  status?: ProcessCompanyStatus;
}

/** Una empresa dentro de una corrida. */
export class RunCompanyRowDto {
  @ApiProperty({ format: 'uuid' })
  distributorId!: string;

  @ApiProperty({ type: String, nullable: true, example: 'Distribuidora Demo' })
  name!: string | null;

  @ApiProperty({ enum: ProcessCompanyStatus })
  status!: ProcessCompanyStatus;

  @ApiProperty({ type: String, format: 'date-time' })
  startedAt!: Date;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: '`null` si no corrió (en pausa, cortacircuito o cerrojo)',
  })
  durationMs!: number | null;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'number' },
    example: { invited: 2 },
  })
  counters!: Record<string, number>;

  @ApiProperty({ type: String, nullable: true })
  error!: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'a91f03c2d4e5b6f7' })
  errorFingerprint!: string | null;
}

export class RunCompaniesResponseDto {
  @ApiProperty({ format: 'uuid' })
  runId!: string;

  @ApiProperty({ enum: ProcessRunStatus })
  status!: ProcessRunStatus;

  @ApiProperty({ type: [RunCompanyRowDto] })
  items!: RunCompanyRowDto[];
}
