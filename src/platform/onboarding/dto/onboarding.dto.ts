import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEmail,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { normalizarEmail } from '../../../common/utils/email.util';
import { CompanyThemeDto } from '../../../distributor/dto/company-theme.dto';
import { OnboardingRunStatus } from '../entities/onboarding-run.entity';

const recortar = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value;

const sinGuionesNiEspacios = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.replace(/[\s-]/g, '') : value;

const correoNormalizado = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? normalizarEmail(value) : value;

export class OnboardingCompanyDto {
  @ApiProperty({ example: 'Gas del Sur', minLength: 2, maxLength: 120 })
  @Transform(recortar)
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ example: 'Gas del Sur SRL', maxLength: 160 })
  @IsOptional()
  @Transform(recortar)
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  legalName?: string;

  @ApiPropertyOptional({
    example: '30712345678',
    description:
      'CUIT: se acepta con guiones o espacios y se guarda con los 11 dígitos',
  })
  @IsOptional()
  @Transform(sinGuionesNiEspacios)
  @IsString()
  @Matches(/^\d{11}$/, { message: 'taxId tiene que tener 11 dígitos (CUIT)' })
  taxId?: string;

  @ApiProperty({
    example: 'gas-del-sur',
    pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$',
    minLength: 2,
    maxLength: 60,
    description:
      'Identificador de la empresa en las direcciones (`/d/<slug>/ingresar`): minúsculas, números y guiones. No se repite, ni con una empresa dada de baja',
  })
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message: 'slug debe ser minúsculas, números y guiones (p. ej. gas-del-sur)',
  })
  slug!: string;

  @ApiPropertyOptional({ example: 'contacto@gasdelsur.com' })
  @IsOptional()
  @Transform(correoNormalizado)
  @IsEmail()
  @MaxLength(120)
  email?: string;

  @ApiPropertyOptional({ example: '+5493764000000', maxLength: 30 })
  @IsOptional()
  @Transform(recortar)
  @IsString()
  @MinLength(6)
  @MaxLength(30)
  phone?: string;
}

export class OnboardingFirstAdminDto {
  @ApiProperty({ example: 'Ana Pérez', minLength: 2, maxLength: 120 })
  @Transform(recortar)
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  @Matches(/^[^<>]*$/, {
    message: 'fullName no puede tener los signos < ni >',
  })
  fullName!: string;

  @ApiProperty({
    example: 'ana@gasdelsur.com',
    description:
      'Correo de su cuenta: ahí recibe el enlace para crear la contraseña. No puede tener ya una cuenta',
  })
  @Transform(correoNormalizado)
  @IsEmail()
  @MaxLength(120)
  email!: string;
}

export class OnboardingPlanDto {
  @ApiProperty({
    example: 'trial',
    description: 'Código de un plan vigente (`GET /v3/platform/plans`)',
  })
  @IsString()
  @Matches(/^[a-z][a-z0-9_]{1,29}$/, {
    message: 'code tiene que ser el código de un plan',
  })
  code!: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 365,
    description:
      'Días de prueba; sólo con el plan `trial`. Sin valor, los del plan',
    example: 30,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  trialDays?: number;
}

export class OnboardingTemplatesDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Plantilla de catálogo: crea sus productos con stock 0',
  })
  @IsOptional()
  @IsUUID()
  catalog?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Plantilla de zonas: crea sus zonas de cobertura sin recargo',
  })
  @IsOptional()
  @IsUUID()
  coverageZones?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Plantilla de parámetros de los procesos automáticos',
  })
  @IsOptional()
  @IsUUID()
  processParams?: string;
}

export class CreateOnboardingDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Lead de plataforma que originó el alta. Al completarla pasa a cliente.',
  })
  @IsOptional()
  @IsUUID()
  leadId?: string;

  @ApiProperty({ type: OnboardingCompanyDto })
  @ValidateNested()
  @Type(() => OnboardingCompanyDto)
  company!: OnboardingCompanyDto;

  @ApiProperty({ type: OnboardingFirstAdminDto })
  @ValidateNested()
  @Type(() => OnboardingFirstAdminDto)
  firstAdmin!: OnboardingFirstAdminDto;

  @ApiProperty({ type: OnboardingPlanDto })
  @ValidateNested()
  @Type(() => OnboardingPlanDto)
  plan!: OnboardingPlanDto;

  @ApiPropertyOptional({ type: OnboardingTemplatesDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => OnboardingTemplatesDto)
  templates?: OnboardingTemplatesDto;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { type: 'boolean' },
    description:
      'Módulos que se apartan del plan: `true` lo habilita aunque el plan no lo traiga, `false` lo deshabilita aunque lo traiga. Lo que coincide con el plan no deja excepción',
    example: { document_reading: false },
  })
  @IsOptional()
  @IsObject()
  modules?: Record<string, boolean>;

  @ApiPropertyOptional({
    type: CompanyThemeDto,
    description:
      'Apariencia inicial; sin valor, la empresa nace con el tema por omisión',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => CompanyThemeDto)
  theme?: CompanyThemeDto;
}

/** El mismo cuerpo, con todo opcional: el asistente valida lo que lleva cargado en cada paso. */
export class ValidateOnboardingDto extends PartialType(CreateOnboardingDto) {}

export class OnboardingConflictDto {
  @ApiProperty({
    example: 'company.slug',
    description: 'Campo del cuerpo con el problema',
  })
  field!: string;

  @ApiProperty({
    example: 'DISTRIBUTOR_SLUG_TAKEN',
    description:
      '`DISTRIBUTOR_SLUG_TAKEN`, `EMAIL_ALREADY_REGISTERED`, `PLAN_NOT_FOUND`, `TRIAL_DAYS_NOT_ALLOWED`, `TEMPLATE_INVALID`, `MODULE_UNKNOWN` o `THEME_CONTRAST_INSUFFICIENT`',
  })
  code!: string;

  @ApiProperty({ example: 'Ya hay una empresa con ese identificador' })
  message!: string;
}

export class OnboardingValidationDto {
  @ApiProperty({ description: 'true si no hay conflictos' })
  valid!: boolean;

  @ApiProperty({ type: [OnboardingConflictDto] })
  conflicts!: OnboardingConflictDto[];
}

export class OnboardingAppliedTemplateDto {
  @ApiProperty({ example: 'catalog' })
  kind!: string;

  @ApiProperty({ format: 'uuid' })
  templateId!: string;

  @ApiProperty({ example: 'Catálogo estándar' })
  name!: string;

  @ApiProperty({ example: 2, description: 'La versión que se copió' })
  version!: number;

  @ApiProperty({
    example: 3,
    description: 'Cuántos productos, zonas o procesos se crearon',
  })
  created!: number;
}

export class OnboardingResultDto {
  @ApiProperty({ format: 'uuid' })
  onboardingId!: string;

  @ApiProperty({ format: 'uuid' })
  distributorId!: string;

  @ApiProperty({ example: 'gas-del-sur' })
  slug!: string;

  @ApiProperty({ format: 'uuid' })
  adminUserId!: string;

  @ApiProperty({ type: [OnboardingAppliedTemplateDto] })
  applied!: OnboardingAppliedTemplateDto[];
}

export class OnboardingHistoryQueryDto {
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

export class OnboardingActorDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Ana Plataforma' })
  name!: string;
}

export class OnboardingHistoryItemDto {
  @ApiProperty({ format: 'uuid' })
  onboardingId!: string;

  @ApiProperty({
    enum: OnboardingRunStatus,
    description:
      '`pending`: el alta está en curso (si quedó sin terminar, la limpieza programada la cierra como `failed`); `completed`: la empresa quedó creada; `failed`: no se creó nada',
  })
  status!: OnboardingRunStatus;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'null en un alta fallida: no quedó ninguna empresa',
  })
  distributorId!: string | null;

  @ApiProperty({ example: 'Gas del Sur' })
  companyName!: string;

  @ApiProperty({ example: 'gas-del-sur' })
  slug!: string;

  @ApiProperty({ example: 'trial' })
  planCode!: string;

  @ApiProperty({
    example: 'ana@gasdelsur.com',
    description: 'Correo de la cuenta del primer administrador',
  })
  firstAdminEmail!: string;

  @ApiProperty({ type: [OnboardingAppliedTemplateDto] })
  applied!: OnboardingAppliedTemplateDto[];

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Por qué falló (sólo en un alta fallida)',
  })
  error!: string | null;

  @ApiProperty({ type: OnboardingActorDto })
  createdBy!: OnboardingActorDto;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;
}

export class OnboardingHistoryResponseDto {
  @ApiProperty({ type: [OnboardingHistoryItemDto] })
  data!: OnboardingHistoryItemDto[];

  @ApiProperty()
  total!: number;

  @ApiProperty()
  limit!: number;

  @ApiProperty()
  offset!: number;
}

export class OnboardingPlanLimitsDto {
  @ApiProperty({ type: Number, nullable: true, example: 3 })
  maxDrivers!: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 2 })
  maxAdmins!: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 300 })
  maxOrdersMonth!: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 5 })
  documentReadingUsdMonth!: number | null;
}

export class OnboardingPlanOptionDto {
  @ApiProperty({ example: 'trial' })
  code!: string;

  @ApiProperty({ example: 'Prueba' })
  name!: string;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 30,
    description:
      'Días de prueba por omisión; `null` si el plan no es de prueba (no admite `trialDays`)',
  })
  trialDays!: number | null;

  @ApiProperty({
    type: OnboardingPlanLimitsDto,
    description: 'Topes del plan; `null` es sin tope',
  })
  limits!: OnboardingPlanLimitsDto;

  @ApiProperty({
    type: [String],
    example: ['chat', 'express'],
    description: 'Los módulos que trae el plan',
  })
  modules!: string[];
}

export class OnboardingModuleOptionDto {
  @ApiProperty({ example: 'chat' })
  key!: string;

  @ApiProperty({ example: 'Chat con clientes' })
  label!: string;
}

export class OnboardingOptionsDto {
  @ApiProperty({ type: [OnboardingPlanOptionDto] })
  plans!: OnboardingPlanOptionDto[];

  @ApiProperty({ type: [OnboardingModuleOptionDto] })
  modules!: OnboardingModuleOptionDto[];
}
