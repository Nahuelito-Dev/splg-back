import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
} from 'class-validator';
import { ProcessName } from '../../domain/process-catalog';

const recortar = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );

/** Cuerpo de `PUT /v3/platform/processes/:process/pause`. */
export class PauseProcessDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'La empresa a pausar. Sin él, se pausa el proceso entero (todas las empresas).',
  })
  @IsOptional()
  @IsUUID()
  distributorId?: string;

  @ApiProperty({
    minLength: 10,
    maxLength: 300,
    example: 'Mantenimiento de la base de envases hasta el lunes',
    description:
      'Por qué se pausa. Es interno de la plataforma: la empresa nunca lo ve.',
  })
  @recortar()
  @IsString()
  @Length(10, 300, {
    message: 'El motivo tiene que tener entre 10 y 300 caracteres',
  })
  reason!: string;

  @ApiPropertyOptional({
    minLength: 1,
    maxLength: 200,
    example: 'Estamos haciendo mejoras: vuelve el lunes',
    description:
      'Lo que ve la empresa en el estado de su módulo mientras dura la pausa. Opcional.',
  })
  @IsOptional()
  @recortar()
  @IsString()
  @Length(1, 200, {
    message:
      'El mensaje para la empresa tiene que tener entre 1 y 200 caracteres',
  })
  publicMessage?: string;

  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    description:
      'Hasta cuándo rige (ISO 8601, futura): a esa hora la pausa se levanta sola. Sin fecha, hasta que se reanude.',
  })
  @IsOptional()
  @IsDateString(
    {},
    { message: 'El vencimiento de la pausa tiene que ser una fecha ISO 8601' },
  )
  until?: string;
}

/** Query de `DELETE /v3/platform/processes/:process/pause`. */
export class ResumeProcessQueryDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'La empresa a reanudar. Sin él, la pausa del proceso entero.',
  })
  @IsOptional()
  @IsUUID()
  distributorId?: string;
}

/** Cuerpo de `POST /v3/platform/processes/:process/run`. */
export class RunProcessDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Reintentar sólo esa empresa (procesos con `manualRun: empresa`). Sin él, corre el proceso entero.',
  })
  @IsOptional()
  @IsUUID()
  distributorId?: string;

  @ApiPropertyOptional({
    maxLength: 300,
    description:
      'Por qué se corre a mano. Queda en la auditoría de datos (alta de `ProcessRun` con el id de la corrida, quién la pidió, el proceso y la empresa) y en la actividad de la plataforma. Es interno: la empresa no lo ve.',
  })
  @IsOptional()
  @recortar()
  @IsString()
  @MaxLength(300, {
    message: 'El motivo no puede tener más de 300 caracteres',
  })
  reason?: string;
}

/** Una pausa vigente, como la ve la plataforma. */
export class ProcessControlResponseDto {
  @ApiProperty({ enum: ProcessName })
  process!: ProcessName;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: '`null`: la pausa es del proceso entero',
  })
  distributorId!: string | null;

  @ApiProperty({ example: true })
  paused!: boolean;

  @ApiProperty({ description: 'Motivo interno de la plataforma' })
  reason!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Lo que ve la empresa; `null` si no se escribió',
  })
  publicMessage!: string | null;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'Hasta cuándo rige; `null` = hasta que se reanude',
  })
  until!: Date | null;

  @ApiProperty({ format: 'uuid', description: 'Quién la puso o la cambió' })
  updatedBy!: string;

  @ApiProperty()
  updatedAt!: Date;
}

/** Respuesta 202 de `POST /v3/platform/processes/:process/run`. */
export class RunAcceptedResponseDto {
  @ApiProperty({
    format: 'uuid',
    description: 'La corrida que arrancó: `GET /v2/process-runs/{runId}`',
  })
  runId!: string;

  @ApiProperty({
    example: '0f6f0c1e-7d0b-4f43-9a52-0d0a3a5d2a11',
    description:
      'La traza del pedido (su `X-Request-Id`): `GET /v2/platform/traces/{traceId}`',
  })
  traceId!: string;
}
