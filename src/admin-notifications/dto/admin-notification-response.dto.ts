import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  CATEGORIAS_DE_AVISO,
  type CategoriaDeAviso,
} from '../categorias-de-avisos';

export class AdminNotificationLinkDto {
  @ApiProperty({
    example: 'order',
    description:
      'Tipo de entidad a la que lleva el aviso (`order`, `claim`...)',
  })
  entity!: string;

  @ApiProperty({ example: '3f1c5a52-6a3e-4d6c-9a0e-2f7b6a1d9c11' })
  id!: string;
}

export class AdminNotificationResponseDto {
  @ApiProperty({ example: '9d8e7f60-1b2c-4d3e-8f4a-5b6c7d8e9f01' })
  id!: string;

  @ApiProperty({ example: 'claim_created', description: 'Tipo de aviso' })
  kind!: string;

  @ApiProperty({ example: 'Nuevo reclamo' })
  title!: string;

  @ApiProperty({ example: 'Pedido #ABC123: Garrafa con pérdida de gas' })
  body!: string;

  @ApiProperty({
    type: AdminNotificationLinkDto,
    nullable: true,
    description: 'A dónde lleva el aviso; `null` si no apunta a nada',
  })
  link!: AdminNotificationLinkDto | null;

  @ApiProperty()
  createdAt!: Date;

  @ApiProperty({
    type: Date,
    nullable: true,
    description: 'Cuándo lo leyó quien consulta; `null` si todavía no',
  })
  readAt!: Date | null;
}

/** Lo que llega al panel por el socket (`admin:notification`): el aviso más su empresa, para que el super admin filtre. */
export class AdminNotificationLiveDto extends AdminNotificationResponseDto {
  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    type: String,
    description: 'La empresa del aviso; `null` en un aviso de la plataforma',
  })
  distributorId!: string | null;
}

export class AdminNotificationListResponseDto {
  @ApiProperty({ type: [AdminNotificationResponseDto] })
  items!: AdminNotificationResponseDto[];

  @ApiProperty({ example: 42, description: 'Total con el filtro aplicado' })
  total!: number;
}

export class UnreadCountResponseDto {
  @ApiProperty({ example: 3 })
  count!: number;
}

export class ReadAllResponseDto {
  @ApiProperty({
    example: 3,
    description: 'Cuántos avisos se marcaron como leídos',
  })
  updated!: number;
}

/** Un aviso de la bandeja en la v3: suma el tema al que pertenece. */
export class AdminNotificationV3ResponseDto extends AdminNotificationResponseDto {
  @ApiProperty({
    enum: CATEGORIAS_DE_AVISO,
    example: 'processes',
    description:
      'Tema del aviso: `processes`, `leads`, `support`, `companies`, `integrations` u `operations` (lo de negocio de una empresa y todo tipo desconocido)',
  })
  category!: CategoriaDeAviso;
}

export class AdminNotificationListV3ResponseDto {
  @ApiProperty({ type: [AdminNotificationV3ResponseDto] })
  items!: AdminNotificationV3ResponseDto[];

  @ApiProperty({ example: 42, description: 'Total con el filtro aplicado' })
  total!: number;
}

/** Los avisos sin leer de cada tema; las seis claves están siempre, en 0 si no hay. */
export class UnreadByCategoryDto {
  @ApiProperty({ example: 2 })
  processes!: number;

  @ApiProperty({ example: 0 })
  leads!: number;

  @ApiProperty({ example: 1 })
  support!: number;

  @ApiProperty({ example: 0 })
  companies!: number;

  @ApiProperty({ example: 0 })
  integrations!: number;

  @ApiProperty({ example: 4 })
  operations!: number;
}

export class UnreadCountV3ResponseDto extends UnreadCountResponseDto {
  @ApiProperty({
    type: UnreadByCategoryDto,
    description: 'Cuántos avisos sin leer hay en cada tema; `count` es la suma',
  })
  byCategory!: UnreadByCategoryDto;
}
