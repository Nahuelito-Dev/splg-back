import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import {
  IsBoolean,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { RegistrarClienteDto } from './registrar-usuario.dto';

/**
 * Consentimiento a los términos y a la privacidad (Ley 25.326), opcional: lo
 * usan las rutas anteriores del alta de cliente. Lo que viene se valida y se
 * guarda; si no viene, el alta sigue como siempre.
 */
export class RegistrarClienteConConsentimientoDto extends RegistrarClienteDto {
  @ApiPropertyOptional({
    description:
      'Aceptó los términos y condiciones. Con `true`, `termsVersion` tiene que ser la vigente',
  })
  @IsOptional()
  @IsBoolean()
  acceptedTerms?: boolean;

  @ApiPropertyOptional({
    example: '2026-11-17',
    description: 'Versión de los términos que aceptó',
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  termsVersion?: string;

  @ApiPropertyOptional({
    description:
      'Aceptó la política de privacidad. Con `true`, `privacyVersion` tiene que ser la vigente',
  })
  @IsOptional()
  @IsBoolean()
  acceptedPrivacy?: boolean;

  @ApiPropertyOptional({
    example: '2026-11-17',
    description: 'Versión de la política de privacidad que aceptó',
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  privacyVersion?: string;
}

/**
 * El alta de cliente de la API v3: el mismo cuerpo que `POST /auth/registro` y
 * el consentimiento **obligatorio**. Los campos son opcionales para el
 * validador a propósito: así un cuerpo sin aceptar responde con el `code` del
 * documento que falta (`TERMS_NOT_ACCEPTED`, `PRIVACY_NOT_ACCEPTED`) en lugar
 * de un 400 genérico.
 */
export class RegistrarClienteV3Dto extends RegistrarClienteConConsentimientoDto {
  @ApiProperty({
    description: 'Tiene que ser `true`, si no: 400 `TERMS_NOT_ACCEPTED`',
  })
  declare acceptedTerms?: boolean;

  @ApiProperty({
    example: '2026-11-17',
    description:
      'Versión vigente de los términos (`TERMS_VERSION`); otra: 409 `TERMS_VERSION_OUTDATED`',
  })
  declare termsVersion?: string;

  @ApiProperty({
    description: 'Tiene que ser `true`, si no: 400 `PRIVACY_NOT_ACCEPTED`',
  })
  declare acceptedPrivacy?: boolean;

  @ApiProperty({
    example: '2026-11-17',
    description:
      'Versión vigente de la política de privacidad (`PRIVACY_VERSION`); otra: 409 `PRIVACY_VERSION_OUTDATED`',
  })
  declare privacyVersion?: string;
}

/** Las versiones vigentes de los documentos legales. */
export class VersionesLegalesDto {
  @ApiProperty({ example: '2026-11-17', description: 'Términos y condiciones' })
  termsVersion!: string;

  @ApiProperty({
    example: '2026-11-17',
    description: 'Política de privacidad',
  })
  privacyVersion!: string;
}

/**
 * El alta de un cliente que ingresó con Google (`POST /v3/auth/registro/google`).
 * El correo y el uid salen del token y la contraseña no existe: ninguno de los
 * dos se acepta en el cuerpo (el validador rechaza los campos de más). El
 * consentimiento es el mismo de `POST /v3/auth/registro`.
 */
export class RegistrarClienteGoogleDto extends OmitType(RegistrarClienteV3Dto, [
  'email',
  'password',
  'full_name',
] as const) {
  @ApiPropertyOptional({
    example: 'Ana Pérez',
    description:
      'Nombre completo (2 caracteres o más). Si falta se usa el nombre del token de Google; si tampoco lo trae, 400 `FULL_NAME_REQUIRED`',
  })
  @IsOptional()
  @IsString()
  @MinLength(2)
  full_name?: string;
}
