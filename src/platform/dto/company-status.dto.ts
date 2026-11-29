import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { SubscriptionStatus } from '../modules/entities/distributor-subscription.entity';

/**
 * Los estados que la plataforma pone a mano (el resto es de la facturación,
 * P5). Van con valores literales: inicializado con `SubscriptionStatus.X`,
 * TypeScript lo emitiría como enum calculado, con mapeo inverso, y `@IsEnum`
 * aceptaría también `TRIAL`, `ACTIVE` y `SUSPENDED`. Que coincidan con los de
 * la suscripción lo fija un test.
 */
export enum CompanyOperationalStatus {
  TRIAL = 'trial',
  ACTIVE = 'active',
  SUSPENDED = 'suspended',
}

const recortar = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class ChangeCompanyStatusDto {
  @ApiProperty({
    enum: CompanyOperationalStatus,
    description:
      'Estado nuevo: `suspended` (no opera), `active` (reactivar) o `trial` (en prueba)',
  })
  @IsEnum(CompanyOperationalStatus)
  status!: CompanyOperationalStatus;

  @ApiProperty({
    minLength: 5,
    maxLength: 500,
    description:
      'Por qué (queda en el historial); sin contar espacios de las puntas',
    example: 'Falta de pago de noviembre',
  })
  @Transform(recortar)
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason!: string;
}

export class CompanyStatusHistoryQueryDto {
  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset: number = 0;
}

export class CompanyStatusActorDto {
  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'null en las filas que dejó la migración (sin actor)',
  })
  id!: string | null;

  @ApiProperty({ description: 'Nombre del actor al momento del cambio' })
  name!: string;
}

export class CompanyStatusHistoryItemDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({
    enum: SubscriptionStatus,
    description:
      'Estado anterior (cualquiera de la suscripción: la reconciliación de datos viejos puede partir de uno de facturación)',
  })
  previousStatus!: string;

  @ApiProperty({ enum: CompanyOperationalStatus })
  newStatus!: CompanyOperationalStatus;

  @ApiProperty()
  reason!: string;

  @ApiProperty({ type: CompanyStatusActorDto })
  actor!: CompanyStatusActorDto;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;
}

export class CompanyStatusChangeDto {
  @ApiProperty({ enum: CompanyOperationalStatus })
  status!: CompanyOperationalStatus;

  @ApiProperty({
    type: CompanyStatusHistoryItemDto,
    description: 'La fila de historial que dejó este cambio',
  })
  lastStatusChange!: CompanyStatusHistoryItemDto;
}

export class CompanyStatusHistoryResponseDto {
  @ApiProperty({
    type: [CompanyStatusHistoryItemDto],
    description: 'Del más nuevo al más viejo',
  })
  items!: CompanyStatusHistoryItemDto[];

  @ApiProperty({
    description: 'Total de cambios de la empresa (no de la página)',
  })
  total!: number;

  @ApiProperty()
  limit!: number;

  @ApiProperty()
  offset!: number;
}
