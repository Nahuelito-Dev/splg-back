import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { normalizarEmail } from '../../common/utils/email.util';

const recortar = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

const correoNormalizado = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? normalizarEmail(value) : value;

const MOTIVO = {
  minLength: 5,
  maxLength: 500,
  description:
    'Por qué (queda en la auditoría y en el aviso a la empresa); sin contar espacios de las puntas',
  example: 'La empresa pidió sumar a su contadora',
} as const;

export class CreateCompanyAdminDto {
  @ApiProperty({ example: 'Ana Pérez', minLength: 2, maxLength: 120 })
  @Transform(recortar)
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  @Matches(/^[^<>]*$/, { message: 'fullName no puede tener los signos < ni >' })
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

  @ApiPropertyOptional({
    example: '+5493764000000',
    description: 'Formato E.164. No puede tener ya una cuenta',
  })
  @IsOptional()
  @Transform(recortar)
  @IsString()
  @Matches(/^\+[1-9]\d{7,14}$/, {
    message: 'phoneNumber tiene que estar en formato E.164 (+549...)',
  })
  phoneNumber?: string;

  @ApiProperty(MOTIVO)
  @Transform(recortar)
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason!: string;
}

export class CompanyAdminReasonDto {
  @ApiProperty(MOTIVO)
  @Transform(recortar)
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason!: string;
}

export class BlockCompanyAdminDto extends CompanyAdminReasonDto {
  @ApiProperty({
    description: '`true` bloquea la cuenta; `false` la desbloquea',
  })
  @IsBoolean()
  blocked!: boolean;
}

export class CompanyAdminCreatedDto {
  @ApiProperty({ format: 'uuid' })
  userId!: string;

  @ApiProperty({ example: 'Ana Pérez' })
  name!: string;

  @ApiProperty({ example: 'ana@gasdelsur.com' })
  email!: string;

  @ApiProperty({
    description:
      'Siempre `true` al crearla: todavía no ingresó. El enlace para crear la contraseña va por correo, nunca en la respuesta',
  })
  pendingAccess!: boolean;
}

export class CompanyAdminAccessLinkDto {
  @ApiProperty({ format: 'uuid' })
  userId!: string;

  @ApiProperty({
    description:
      'El correo quedó en la cola de envío (no se garantiza la entrega)',
  })
  queued!: boolean;
}

export class CompanyAdminBlockDto {
  @ApiProperty({ format: 'uuid' })
  userId!: string;

  @ApiProperty({ description: 'Cómo quedó la cuenta' })
  blocked!: boolean;

  @ApiProperty({
    description:
      '`false` si la cuenta ya estaba en ese estado: no se cambió nada ni se avisó a la empresa',
  })
  changed!: boolean;
}
