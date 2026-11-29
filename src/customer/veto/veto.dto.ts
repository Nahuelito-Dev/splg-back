import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

const sinEspacios = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/** Vetar a un cliente en la distribuidora: el motivo es obligatorio. */
export class VetarClienteDto {
  @ApiProperty({
    example: 'Amenazó al chofer en la última entrega',
    maxLength: 500,
    description:
      'Por qué se veta al cliente. Queda en la historia del veto y en la auditoría.',
  })
  @Transform(sinEspacios)
  @IsString()
  @IsNotEmpty({ message: 'Indicá el motivo del veto' })
  @MaxLength(500)
  reason!: string;
}

/** Un veto de la distribuidora a un cliente, vigente o levantado. */
export class VetoDeClienteDto {
  @ApiProperty({ format: 'uuid' })
  vetoId!: string;

  @ApiProperty({ format: 'uuid', description: 'La cuenta del cliente' })
  userId!: string;

  @ApiProperty({ format: 'uuid' })
  distributorId!: string;

  @ApiProperty({ example: 'Amenazó al chofer en la última entrega' })
  reason!: string;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'Quién lo puso; null si esa cuenta ya no existe',
  })
  vetoedByUserId!: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  vetoedAt!: Date;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'Cuándo se levantó; null mientras está vigente',
  })
  liftedAt!: Date | null;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'Quién lo levantó; null si sigue vigente',
  })
  liftedByUserId!: string | null;
}
