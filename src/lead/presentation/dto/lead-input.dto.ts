import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsDateString,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ExportFormat } from '../../../exports/export.types';
import {
  normalizarCorreo,
  normalizarTelefono,
} from '../../domain/lead-contacto';
import {
  LeadDiscardReason,
  LeadSource,
  LeadStatus,
} from '../../domain/lead.enums';

const Recortar = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );

/** Un texto vacío cuenta como «sin dato». */
const VacioANulo = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || null : value,
  );

const ACorreo = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? normalizarCorreo(value) : value,
  );

/** Lleva el teléfono a E.164; si no se puede, queda como vino y la validación lo rechaza. */
const ATelefono = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string'
      ? (normalizarTelefono(value) ?? (value.trim() || null))
      : value,
  );

const ALista = () =>
  Transform(({ value }: { value: unknown }) => {
    const partes: unknown[] | null = Array.isArray(value)
      ? value.flatMap((v: unknown) =>
          typeof v === 'string' ? v.split(',') : [v],
        )
      : typeof value === 'string'
        ? value.split(',')
        : null;
    if (!partes) return value;
    return [
      ...new Set(
        partes
          .map((v) => (typeof v === 'string' ? v.trim() : v))
          .filter((v) => v !== ''),
      ),
    ];
  });

const TELEFONO_E164 = /^\+[1-9]\d{7,14}$/;
const MENSAJE_TELEFONO =
  'El teléfono no es válido: escribilo con el código de área (por ejemplo 341 555 1212 o +54 9 341 555 1212)';

/** Las UTM y el origen de la visita que manda la landing. */
export class LeadUtmDto {
  @ApiPropertyOptional({ maxLength: 300, example: 'google' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  utmSource?: string;

  @ApiPropertyOptional({ maxLength: 300, example: 'cpc' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  utmMedium?: string;

  @ApiPropertyOptional({ maxLength: 300, example: 'lanzamiento' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  utmCampaign?: string;

  @ApiPropertyOptional({ maxLength: 300 })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  referrer?: string;

  @ApiPropertyOptional({ maxLength: 300, example: '/demo' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  page?: string;
}

/** Los datos de contacto y de la empresa, comunes a todas las altas. */
class LeadDatosDto {
  @ApiProperty({ maxLength: 120, example: 'Laura Gómez' })
  @Recortar()
  @IsString()
  @Length(1, 120)
  contactName!: string;

  @ApiPropertyOptional({
    maxLength: 160,
    nullable: true,
    type: String,
    example: 'Gas del Litoral',
  })
  @IsOptional()
  @VacioANulo()
  @IsString()
  @MaxLength(160)
  companyName?: string | null;

  @ApiPropertyOptional({
    maxLength: 120,
    nullable: true,
    type: String,
    example: 'Posadas',
  })
  @IsOptional()
  @VacioANulo()
  @IsString()
  @MaxLength(120)
  city?: string | null;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 10000,
    nullable: true,
    type: Number,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10000)
  driversCount?: number | null;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 100000,
    nullable: true,
    type: Number,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100000)
  ordersPerDay?: number | null;

  @ApiPropertyOptional({
    maxLength: 254,
    nullable: true,
    type: String,
    example: 'laura@gasdellitoral.com',
  })
  @IsOptional()
  @ACorreo()
  @IsEmail()
  @MaxLength(254)
  email?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Se guarda en E.164 (`+549…`)',
    example: '+5493415551212',
  })
  @IsOptional()
  @ATelefono()
  @Matches(TELEFONO_E164, { message: MENSAJE_TELEFONO })
  phone?: string | null;

  @ApiPropertyOptional({ maxLength: 2000, nullable: true, type: String })
  @IsOptional()
  @VacioANulo()
  @IsString()
  @MaxLength(2000)
  message?: string | null;
}

/**
 * El alta pública de la landing. Se valida sin descartar los campos de más:
 * el cuerpo completo queda en `formPayload`. Va firmado (`X-Lead-Signature`).
 */
export class LeadIngestDto extends LeadDatosDto {
  @ApiPropertyOptional({ type: LeadUtmDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => LeadUtmDto)
  utm?: LeadUtmDto;
}

/** Alta manual de un lead (lo carga el equipo de OrixTech). */
export class CreateLeadDto extends LeadDatosDto {
  @ApiPropertyOptional({
    enum: [LeadSource.MANUAL, LeadSource.WHATSAPP],
    default: LeadSource.MANUAL,
    description: '`whatsapp` si el contacto llegó por ahí y lo carga el equipo',
  })
  @IsOptional()
  @IsIn([LeadSource.MANUAL, LeadSource.WHATSAPP])
  source: LeadSource.MANUAL | LeadSource.WHATSAPP = LeadSource.MANUAL;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    type: String,
    description: 'Quién del equipo se ocupa',
  })
  @IsOptional()
  @IsUUID('4')
  assignedTo?: string | null;
}

/** Edición de los datos de contacto y del responsable (no del estado). Lo que no viene queda como estaba; `null` borra. */
export class UpdateLeadDto {
  @ApiPropertyOptional({ maxLength: 120 })
  @ValidateIf((_, valor) => valor !== undefined)
  @Recortar()
  @IsString()
  @Length(1, 120)
  contactName?: string;

  @ApiPropertyOptional({ maxLength: 160, nullable: true, type: String })
  @IsOptional()
  @VacioANulo()
  @IsString()
  @MaxLength(160)
  companyName?: string | null;

  @ApiPropertyOptional({ maxLength: 120, nullable: true, type: String })
  @IsOptional()
  @VacioANulo()
  @IsString()
  @MaxLength(120)
  city?: string | null;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 10000,
    nullable: true,
    type: Number,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10000)
  driversCount?: number | null;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 100000,
    nullable: true,
    type: Number,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100000)
  ordersPerDay?: number | null;

  @ApiPropertyOptional({ maxLength: 254, nullable: true, type: String })
  @IsOptional()
  @ACorreo()
  @IsEmail()
  @MaxLength(254)
  email?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    example: '+5493415551212',
  })
  @IsOptional()
  @ATelefono()
  @Matches(TELEFONO_E164, { message: MENSAJE_TELEFONO })
  phone?: string | null;

  @ApiPropertyOptional({ maxLength: 2000, nullable: true, type: String })
  @IsOptional()
  @VacioANulo()
  @IsString()
  @MaxLength(2000)
  message?: string | null;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    type: String,
    description: '`null` lo deja sin responsable',
  })
  @IsOptional()
  @IsUUID('4')
  assignedTo?: string | null;
}

export class ChangeLeadStatusDto {
  @ApiProperty({
    enum: LeadStatus,
    description: '`customer` no se pone a mano: lo marca la alta guiada',
  })
  @IsEnum(LeadStatus)
  status!: LeadStatus;

  @ApiPropertyOptional({
    maxLength: 2000,
    description: 'Obligatoria al reabrir un lead descartado',
  })
  @IsOptional()
  @Recortar()
  @IsString()
  @Length(1, 2000)
  note?: string;

  @ApiPropertyOptional({
    enum: LeadDiscardReason,
    description: 'Obligatorio al descartar',
  })
  @IsOptional()
  @IsEnum(LeadDiscardReason)
  discardReason?: LeadDiscardReason;

  @ApiPropertyOptional({
    maxLength: 300,
    description: 'Obligatoria si el motivo es `other`',
  })
  @IsOptional()
  @Recortar()
  @IsString()
  @Length(1, 300)
  discardNote?: string;
}

export class AddLeadNoteDto {
  @ApiProperty({
    minLength: 1,
    maxLength: 2000,
    example: 'Lo llamé: quiere ver la demo el jueves.',
  })
  @Recortar()
  @IsString()
  @Length(1, 2000)
  note!: string;
}

const RESPONSABLE =
  /^(me|none|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/;

/** Filtros del listado y del exporte. */
export class QueryLeadFiltersDto {
  @ApiPropertyOptional({
    enum: LeadStatus,
    isArray: true,
    description: 'Uno o varios, separados por coma',
  })
  @IsOptional()
  @ALista()
  @IsEnum(LeadStatus, { each: true })
  status?: LeadStatus[];

  @ApiPropertyOptional({
    enum: LeadSource,
    isArray: true,
    description: 'Uno o varios, separados por coma',
  })
  @IsOptional()
  @ALista()
  @IsEnum(LeadSource, { each: true })
  source?: LeadSource[];

  @ApiPropertyOptional({
    description:
      '`me` (los míos), `none` (sin responsable) o el id de un integrante del equipo',
  })
  @IsOptional()
  @Matches(RESPONSABLE, {
    message:
      'El responsable tiene que ser «me», «none» o un identificador válido',
  })
  assignedTo?: string;

  @ApiPropertyOptional({
    maxLength: 120,
    description: 'Nombre, empresa, correo, teléfono o ciudad',
  })
  @IsOptional()
  @Recortar()
  @IsString()
  @MaxLength(120)
  q?: string;

  @ApiPropertyOptional({
    description: 'Alta desde este día (inclusive, AAAA-MM-DD)',
  })
  @IsOptional()
  @IsDateString({ strict: true })
  from?: string;

  @ApiPropertyOptional({
    description: 'Alta hasta este día (inclusive, AAAA-MM-DD)',
  })
  @IsOptional()
  @IsDateString({ strict: true })
  to?: string;
}

export class QueryLeadExportDto extends QueryLeadFiltersDto {
  @ApiPropertyOptional({ enum: ExportFormat, default: ExportFormat.CSV })
  @IsOptional()
  @IsEnum(ExportFormat)
  format?: ExportFormat;
}

export class QueryLeadsDto extends QueryLeadFiltersDto {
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

export class QueryLeadEventsDto {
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
