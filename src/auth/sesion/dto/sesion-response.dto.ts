import { ApiProperty } from '@nestjs/swagger';
import { UserResponseDto } from '../../../users/dto/user-response.dto';
import { RequestSource } from '../../enum/request-source.enum';
import type { UserSession } from '../entities/user-session.entity';

/** En qué quedó el ingreso. */
export enum EstadoDeLaSesion {
  /** La cuenta existe y puede operar. */
  AUTHENTICATED = 'AUTHENTICATED',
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
    description: 'El usuario de la sesión: lo mismo que `GET /v3/auth/me`.',
  })
  user!: UserResponseDto;

  @ApiProperty({ type: SesionDelDispositivoDto })
  session!: SesionDelDispositivoDto;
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
