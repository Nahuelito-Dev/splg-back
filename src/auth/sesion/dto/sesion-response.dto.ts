import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { UserResponseDto } from '../../../users/dto/user-response.dto';
import { RequestSource } from '../../enum/request-source.enum';
import type { UserSession } from '../entities/user-session.entity';

/** En qué quedó el ingreso. */
export enum EstadoDeLaSesion {
  /** La cuenta existe y puede operar. */
  AUTHENTICATED = 'AUTHENTICATED',
  /**
   * El token de Google es válido pero la cuenta todavía no existe: la app
   * completa el alta con `POST /v3/auth/registro/google`.
   */
  ONBOARDING_REQUIRED = 'ONBOARDING_REQUIRED',
}

/** Lo que la app puede precargar del token de Google en el formulario de alta. */
export class PerfilDeGoogleDto {
  @ApiProperty({ example: 'ana@gmail.com' })
  email!: string;

  @ApiProperty({ type: String, nullable: true, example: 'Ana Pérez' })
  fullName!: string | null;

  @ApiProperty({ type: String, nullable: true })
  photoUrl!: string | null;
}

export class SesionDelDispositivoDto {
  @ApiProperty({ format: 'uuid' })
  sessionId!: string;

  @ApiProperty({ enum: RequestSource })
  clientSource!: RequestSource;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'El `deviceId` con el que se abrió; `null` si no se mandó.',
  })
  deviceId!: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'Último uso. Se actualiza como mucho cada 5 minutos.',
  })
  lastSeenAt!: Date;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'Vence a los 30 días sin uso.',
  })
  expiresAt!: Date;

  static desde(sesion: UserSession): SesionDelDispositivoDto {
    const dto = new SesionDelDispositivoDto();
    dto.sessionId = sesion.sessionId;
    dto.clientSource = sesion.clientSource;
    dto.deviceId = sesion.deviceId || null;
    dto.createdAt = sesion.createdAt;
    dto.lastSeenAt = sesion.lastSeenAt;
    dto.expiresAt = sesion.expiresAt;
    return dto;
  }
}

export class SesionAbiertaDto {
  @ApiProperty({ enum: EstadoDeLaSesion })
  status!: EstadoDeLaSesion;

  @ApiProperty({
    type: UserResponseDto,
    nullable: true,
    description:
      'El usuario de la sesión: lo mismo que `GET /v3/auth/me`. `null` con `ONBOARDING_REQUIRED`.',
  })
  user!: UserResponseDto | null;

  @ApiProperty({
    type: SesionDelDispositivoDto,
    nullable: true,
    description: '`null` con `ONBOARDING_REQUIRED`: todavía no hay sesión.',
  })
  session!: SesionDelDispositivoDto | null;

  @ApiPropertyOptional({
    type: PerfilDeGoogleDto,
    description:
      'Sólo con `ONBOARDING_REQUIRED`: los datos del token de Google para precargar el alta.',
  })
  profile?: PerfilDeGoogleDto;
}

export class SesionCerradaDto {
  @ApiProperty({
    description:
      'Sesiones que se cerraron (0 si ya estaba cerrada: la salida es idempotente).',
  })
  closedSessions!: number;

  @ApiProperty({
    description:
      'Se desvinculó el token de notificaciones push del dispositivo.',
  })
  pushTokenUnlinked!: boolean;

  @ApiProperty({
    description: 'Se revocaron los refresh tokens de la cuenta (`revokeAll`).',
  })
  tokensRevoked!: boolean;
}
