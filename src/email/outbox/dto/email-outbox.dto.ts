import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { NotificationLogItemDto } from '../../../notification-log/dto/notification-log.dto';
import {
  EstadoDelCorreo,
  MotivoDeDescarte,
  TipoDeErrorDelCorreo,
} from '../domain/email-outbox';

/** Filtros de la cola de correos. */
export class QueryEmailOutboxDto {
  @ApiPropertyOptional({ enum: EstadoDelCorreo })
  @IsOptional()
  @IsEnum(EstadoDelCorreo)
  status?: EstadoDelCorreo;

  @ApiPropertyOptional({
    example: 'ADMIN_NOTIFICATION',
    description: 'Tipo exacto del correo',
  })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  type?: string;

  @ApiPropertyOptional({
    type: String,
    format: 'date',
    description: 'Encolados desde este día (inclusive, hora de Argentina)',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from debe ser YYYY-MM-DD' })
  @IsISO8601({ strict: true })
  from?: string;

  @ApiPropertyOptional({
    type: String,
    format: 'date',
    description: 'Encolados hasta este día (inclusive, hora de Argentina)',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to debe ser YYYY-MM-DD' })
  @IsISO8601({ strict: true })
  to?: string;

  @ApiPropertyOptional({
    description: 'Parte del destinatario enmascarado o del asunto',
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  term?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  orderId?: string;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @ApiPropertyOptional({ default: 0, minimum: 0, maximum: 10000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10000)
  offset?: number = 0;
}

export class DescartarCorreoDto {
  @ApiPropertyOptional({
    maxLength: 200,
    example: 'El cliente ya lo resolvió por teléfono',
    description:
      'Por qué se descarta. Queda en la auditoría de la request; la fila guarda el motivo `manual`.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}

export class EmailOutboxItemDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'ADMIN_NOTIFICATION' })
  type!: string;

  @ApiProperty({
    example: 'Aviso al administrador',
    description: 'El tipo en castellano, para mostrar',
  })
  typeLabel!: string;

  @ApiProperty({ example: 'n***@dominio.com' })
  recipientMasked!: string;

  @ApiProperty()
  subject!: string;

  @ApiProperty({ enum: EstadoDelCorreo })
  status!: EstadoDelCorreo;

  @ApiProperty({ example: 2 })
  attempts!: number;

  @ApiProperty({ example: 8 })
  maxAttempts!: number;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'Cuándo vuelve a intentarse; `null` si ya está cerrado',
  })
  nextAttemptAt!: Date | null;

  @ApiProperty({ type: String, nullable: true })
  lastError!: string | null;

  @ApiProperty({ enum: TipoDeErrorDelCorreo, nullable: true })
  lastErrorKind!: TipoDeErrorDelCorreo | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  sentAt!: Date | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  closedAt!: Date | null;

  @ApiProperty({ enum: MotivoDeDescarte, nullable: true })
  discardReason!: MotivoDeDescarte | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  orderId!: string | null;

  @ApiProperty({
    description:
      '`true` si `POST :id/resend` puede reenviarlo ahora (fallido o descartado, del tipo reenviable, con cuerpo y, si lleva credencial, dentro de su vigencia)',
  })
  canResend!: boolean;
}

export class EmailOutboxPageDto {
  @ApiProperty({ type: [EmailOutboxItemDto] })
  data!: EmailOutboxItemDto[];

  @ApiProperty({ example: 12 })
  total!: number;

  @ApiProperty({ example: 20 })
  limit!: number;

  @ApiProperty({ example: 0 })
  offset!: number;
}

export class IntentoDeCorreoDto {
  @ApiProperty({ type: String, format: 'date-time' })
  at!: string;

  @ApiProperty({
    description: '`ok` si salió, o el tipo de error',
    enum: ['ok', ...Object.values(TipoDeErrorDelCorreo)],
  })
  kind!: string;

  @ApiProperty({ type: String, nullable: true })
  error!: string | null;

  @ApiProperty({
    example: 420,
    description: 'Milisegundos que tardó el intento',
  })
  ms!: number;
}

export class EmailOutboxDetailDto extends EmailOutboxItemDto {
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  expiresAt!: Date | null;

  @ApiProperty({ example: 0, description: 'Reenvíos manuales hechos' })
  manualResends!: number;

  @ApiProperty({
    type: [IntentoDeCorreoDto],
    description: 'Los últimos 10 intentos, del más viejo al más nuevo',
  })
  attemptLog!: IntentoDeCorreoDto[];

  @ApiProperty({
    type: [NotificationLogItemDto],
    description:
      'Las filas del registro de avisos que cerraron este correo, del más nuevo al más viejo',
  })
  notifications!: NotificationLogItemDto[];
}

export class ReenvioDeCorreoDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: [EstadoDelCorreo.PENDING] })
  status!: EstadoDelCorreo.PENDING;
}

export class DescarteDeCorreoDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: [EstadoDelCorreo.DISCARDED] })
  status!: EstadoDelCorreo.DISCARDED;
}
