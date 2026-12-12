import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsInt,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';

const recortar = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/** Cuerpo de los `PUT` de ajustes técnicos. */
export class SetTechnicalSettingDto {
  @ApiProperty({
    type: 'integer',
    nullable: true,
    description:
      'El valor nuevo, dentro del rango y múltiplo del paso del ajuste. `null` lo quita: en una empresa vuelve a regir el valor general; en el general, el de fábrica. El campo es obligatorio',
    example: 30,
  })
  @ValidateIf((o: SetTechnicalSettingDto) => o.value !== null)
  @IsInt()
  value!: number | null;

  @ApiProperty({
    minLength: 5,
    maxLength: 500,
    description: 'Por qué se cambia (sin contar espacios de las puntas)',
    example: 'Los pedidos esperaban demasiado en la hora pico',
  })
  @Transform(recortar)
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason!: string;
}

export class TechnicalSettingChangeDto {
  @ApiProperty({ description: 'Motivo del último cambio' })
  reason!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: Date;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Nombre de quien lo cambió (null si fue la migración)',
  })
  updatedByName!: string | null;
}

export class TechnicalSettingExceptionDto extends TechnicalSettingChangeDto {
  @ApiProperty({ format: 'uuid' })
  distributorId!: string;

  @ApiProperty({ example: 'Distribuidora Demo' })
  distributorName!: string;

  @ApiProperty({ type: 'integer', example: 30 })
  value!: number;
}

export class TechnicalSettingDto {
  @ApiProperty({ example: 'scheduled_tasks.dispatchRetrySeconds' })
  key!: string;

  @ApiProperty({ example: 'scheduled_tasks' })
  process!: string;

  @ApiProperty({ example: 'Tareas programadas' })
  processTitle!: string;

  @ApiProperty({ example: 'Cada cuánto se reintenta el despacho' })
  label!: string;

  @ApiProperty({
    description: '`s`, `min`, `m` o vacío si es una cantidad',
    example: 's',
  })
  unit!: string;

  @ApiProperty({ type: 'integer', example: 15 })
  min!: number;

  @ApiProperty({ type: 'integer', example: 300 })
  max!: number;

  @ApiProperty({
    type: 'integer',
    description: 'El valor es múltiplo de este paso',
    example: 15,
  })
  step!: number;

  @ApiProperty({
    type: 'integer',
    description: 'Valor de fábrica: rige si no se fijó uno general',
    example: 60,
  })
  defaultValue!: number;

  @ApiProperty({
    type: 'integer',
    nullable: true,
    description: 'Valor general fijado por la plataforma (null: ninguno)',
    example: 30,
  })
  globalValue!: number | null;

  @ApiProperty({
    type: TechnicalSettingChangeDto,
    nullable: true,
    description:
      'Último cambio del valor general, incluso si fue volver al de fábrica',
  })
  globalChange!: TechnicalSettingChangeDto | null;

  @ApiProperty({
    type: [TechnicalSettingExceptionDto],
    description: 'Empresas con un valor propio, por nombre',
  })
  exceptions!: TechnicalSettingExceptionDto[];
}

export class TechnicalSettingsResponseDto {
  @ApiProperty({ type: [TechnicalSettingDto] })
  items!: TechnicalSettingDto[];
}
