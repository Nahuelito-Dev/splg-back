import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsOptional,
  IsString,
  Length,
  Matches,
} from 'class-validator';

/** Letras, números y `. _ : -`: lo que arman los identificadores de dispositivo. */
const DISPOSITIVO = /^[A-Za-z0-9._:-]+$/;

const MENSAJE_DEL_DISPOSITIVO =
  'sólo admite letras, números, punto, guion, guion bajo y dos puntos';

const DESCRIPCION_DEL_DISPOSITIVO =
  'Identificador estable del dispositivo o del navegador, generado por el cliente (8 a 128 caracteres: letras, números y `. _ : -`). Sin él, la sesión es una sola por usuario y aplicación.';

export class AbrirSesionDto {
  @ApiPropertyOptional({
    description: DESCRIPCION_DEL_DISPOSITIVO,
    example: '0b6f7d2e-5a43-4c5e-9a2b-7f1d3c9e8a10',
  })
  @IsOptional()
  @IsString()
  @Length(8, 128)
  @Matches(DISPOSITIVO, {
    message: MENSAJE_DEL_DISPOSITIVO,
  })
  deviceId?: string;
}

export class CerrarSesionDto {
  @ApiPropertyOptional({
    description: DESCRIPCION_DEL_DISPOSITIVO,
    example: '0b6f7d2e-5a43-4c5e-9a2b-7f1d3c9e8a10',
  })
  @IsOptional()
  @IsString()
  @Length(8, 128)
  @Matches(DISPOSITIVO, {
    message: MENSAJE_DEL_DISPOSITIVO,
  })
  deviceId?: string;

  @ApiPropertyOptional({
    description:
      'Token de notificaciones push de este dispositivo. Si es el que la cuenta tiene guardado, se desvincula.',
  })
  @IsOptional()
  @IsString()
  @Length(1, 4096)
  notificationToken?: string;

  @ApiPropertyOptional({
    description:
      'Salir de todos los dispositivos: cierra todas las sesiones abiertas de la cuenta y revoca sus refresh tokens. Sin el campo, sale sólo de este.',
  })
  @IsOptional()
  @IsBoolean()
  revokeAll?: boolean;
}
