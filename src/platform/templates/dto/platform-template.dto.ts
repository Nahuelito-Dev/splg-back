import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { PlatformTemplateKind } from '../entities/platform-template.entity';

const recortar = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value;

/** Un texto vacío en la región es «sin región». */
const regionONula = ({ value }: { value: unknown }): unknown => {
  const recortada = recortar({ value });
  return recortada === '' ? null : recortada;
};

const aBooleano = ({ value }: { value: unknown }): unknown =>
  value === 'true' ? true : value === 'false' ? false : value;

const DESCRIPCION_DEL_CONTENIDO =
  'Según `kind`. `catalog`: `{ items: [{ type, weight, price, container_price?, description? }] }` (1 a 50 productos, sin repetir `type`; las reglas del alta de una garrafa). `coverage_zones`: `{ zones: [{ name, polygon, label?, color? }] }` (1 a 30 zonas, sin repetir `name`; `polygon` es el anillo `[longitud, latitud]` del alta de una zona). `process_params`: `{ processes: { <proceso>: { <parámetro>: número } } }` con los procesos y rangos de `GET /module-config/processes`';

export class CreatePlatformTemplateDto {
  @ApiProperty({ enum: PlatformTemplateKind })
  @IsEnum(PlatformTemplateKind)
  kind!: PlatformTemplateKind;

  @ApiProperty({ minLength: 2, maxLength: 80, example: 'Catálogo estándar' })
  @Transform(recortar)
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    minLength: 2,
    maxLength: 80,
    description: 'Ciudad o provincia para la que se armó (sólo orienta)',
    example: 'Posadas, Misiones',
  })
  @IsOptional()
  @Transform(regionONula)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  region?: string | null;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: DESCRIPCION_DEL_CONTENIDO,
    example: { items: [{ type: 'Garrafa 10 kg', weight: 10, price: 15000 }] },
  })
  @IsObject()
  payload!: Record<string, unknown>;

  @ApiPropertyOptional({
    default: true,
    description: 'Inactiva no se ofrece en el alta guiada',
  })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

/** `kind` no se cambia: una plantilla de catálogo no pasa a ser de zonas. */
export class UpdatePlatformTemplateDto {
  @ApiPropertyOptional({ minLength: 2, maxLength: 80 })
  @IsOptional()
  @Transform(recortar)
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name?: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    minLength: 2,
    maxLength: 80,
  })
  @IsOptional()
  @Transform(regionONula)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  region?: string | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description: DESCRIPCION_DEL_CONTENIDO,
  })
  @IsOptional()
  @IsObject()
  payload?: Record<string, unknown>;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class PlatformTemplatesQueryDto {
  @ApiPropertyOptional({ enum: PlatformTemplateKind })
  @IsOptional()
  @IsEnum(PlatformTemplateKind)
  kind?: PlatformTemplateKind;

  @ApiPropertyOptional({
    default: false,
    description: 'Con `true` lista también las inactivas',
  })
  @IsOptional()
  @Transform(aBooleano)
  @IsBoolean()
  includeInactive: boolean = false;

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

export class PlatformTemplateDto {
  @ApiProperty({ format: 'uuid' })
  templateId!: string;

  @ApiProperty({ enum: PlatformTemplateKind })
  kind!: PlatformTemplateKind;

  @ApiProperty()
  name!: string;

  @ApiProperty({ type: String, nullable: true })
  region!: string | null;

  @ApiProperty({ example: 1, description: 'Sube con cada modificación' })
  version!: number;

  @ApiProperty({
    example: 3,
    description: 'Cuántos productos, zonas o procesos trae',
  })
  itemCount!: number;

  @ApiProperty({ type: 'object', additionalProperties: true })
  payload!: Record<string, unknown>;

  @ApiProperty()
  isActive!: boolean;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: Date;
}

export class PlatformTemplatesResponseDto {
  @ApiProperty({ type: [PlatformTemplateDto] })
  data!: PlatformTemplateDto[];

  @ApiProperty()
  total!: number;

  @ApiProperty()
  limit!: number;

  @ApiProperty()
  offset!: number;
}

export class TemplatePreviewProductDto {
  @ApiProperty({ example: 'Garrafa 10 kg' })
  type!: string;

  @ApiProperty({ example: 10 })
  weight!: number;

  @ApiProperty({
    example: '15000.00',
    description: 'Precio sugerido, con 2 decimales',
  })
  price!: string;

  @ApiProperty({ type: String, nullable: true, example: '45000.00' })
  containerPrice!: string | null;

  @ApiProperty({ type: String, nullable: true })
  description!: string | null;
}

export class TemplatePreviewZoneDto {
  @ApiProperty({ example: 'Centro' })
  name!: string;

  @ApiProperty({ type: String, nullable: true })
  label!: string | null;

  @ApiProperty({ type: String, nullable: true, example: '#FF7A00' })
  color!: string | null;

  @ApiProperty({
    description: 'Anillo cerrado `[longitud, latitud]`',
    type: 'array',
    items: { type: 'array', items: { type: 'number' } },
  })
  polygon!: number[][];
}

export class TemplatePreviewParamDto {
  @ApiProperty({ example: 'cronHour' })
  key!: string;

  @ApiProperty({ example: 'Hora de ejecución diaria (hora de Argentina)' })
  description!: string;

  @ApiProperty({ type: String, nullable: true, example: 'h' })
  unit!: string | null;

  @ApiProperty({ example: 4 })
  value!: number;

  @ApiProperty({ example: 3, description: 'El valor por omisión del sistema' })
  default!: number;
}

export class TemplatePreviewProcessDto {
  @ApiProperty({ example: 'fleet_planner' })
  process!: string;

  @ApiProperty({ example: 'Planificador de flota' })
  title!: string;

  @ApiProperty({
    type: [TemplatePreviewParamDto],
    description: 'Sólo los parámetros que la plantilla cambia',
  })
  params!: TemplatePreviewParamDto[];
}

/** Lo que el alta crearía con la plantilla, listo para mostrar. */
export class PlatformTemplatePreviewDto {
  @ApiProperty({ format: 'uuid' })
  templateId!: string;

  @ApiProperty({ enum: PlatformTemplateKind })
  kind!: PlatformTemplateKind;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  version!: number;

  @ApiProperty({
    type: [TemplatePreviewProductDto],
    description: 'Productos (vacío si la plantilla no es de catálogo)',
  })
  products!: TemplatePreviewProductDto[];

  @ApiProperty({
    type: [TemplatePreviewZoneDto],
    description: 'Zonas (vacío si la plantilla no es de zonas)',
  })
  zones!: TemplatePreviewZoneDto[];

  @ApiProperty({
    type: [TemplatePreviewProcessDto],
    description: 'Procesos (vacío si la plantilla no es de parámetros)',
  })
  processes!: TemplatePreviewProcessDto[];
}
