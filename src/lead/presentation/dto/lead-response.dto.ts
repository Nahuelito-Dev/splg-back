import { ApiProperty } from '@nestjs/swagger';
import {
  LeadDiscardReason,
  LeadEventType,
  LeadSource,
  LeadStatus,
} from '../../domain/lead.enums';

export class LeadPersonDto {
  @ApiProperty({ format: 'uuid' })
  userId!: string;

  @ApiProperty({ example: 'Soporte OrixTech' })
  name!: string;
}

/** A quién se le puede asignar un lead. */
export class LeadAssigneeDto {
  @ApiProperty({ format: 'uuid' })
  userId!: string;

  @ApiProperty({ example: 'Soporte OrixTech' })
  fullName!: string;

  @ApiProperty({
    nullable: true,
    type: String,
    example: 'soporte@orixtech.com',
  })
  email!: string | null;
}

export class LeadSummaryDto {
  @ApiProperty({ format: 'uuid' })
  leadId!: string;

  @ApiProperty({ enum: LeadSource })
  source!: LeadSource;

  @ApiProperty({ enum: LeadStatus })
  status!: LeadStatus;

  @ApiProperty()
  contactName!: string;

  @ApiProperty({ nullable: true, type: String })
  companyName!: string | null;

  @ApiProperty({ nullable: true, type: String })
  city!: string | null;

  @ApiProperty({ nullable: true, type: Number })
  driversCount!: number | null;

  @ApiProperty({ nullable: true, type: Number })
  ordersPerDay!: number | null;

  @ApiProperty({ nullable: true, type: String })
  email!: string | null;

  @ApiProperty({ nullable: true, type: String, example: '+5493415551212' })
  phone!: string | null;

  @ApiProperty({ type: LeadPersonDto, nullable: true })
  assignedTo!: LeadPersonDto | null;

  @ApiProperty({ enum: LeadDiscardReason, nullable: true })
  discardReason!: LeadDiscardReason | null;

  @ApiProperty({ format: 'date-time' })
  lastActivityAt!: string;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}

/** Cuántos leads hay en cada estado (con los filtros del listado, menos el de estado). */
export class LeadCountsDto {
  @ApiProperty() new!: number;
  @ApiProperty() in_review!: number;
  @ApiProperty() contacted!: number;
  @ApiProperty() in_progress!: number;
  @ApiProperty() won!: number;
  @ApiProperty() customer!: number;
  @ApiProperty() discarded!: number;
}

export class LeadListResponseDto {
  @ApiProperty({ type: [LeadSummaryDto] })
  items!: LeadSummaryDto[];

  @ApiProperty({
    description: 'Los que cumplen los filtros (con el de estado)',
  })
  total!: number;

  @ApiProperty({ type: LeadCountsDto })
  counts!: LeadCountsDto;
}

export class LeadRepeatedDto {
  @ApiProperty({ format: 'uuid' })
  leadId!: string;

  @ApiProperty({ enum: LeadSource })
  source!: LeadSource;

  @ApiProperty({ enum: LeadStatus })
  status!: LeadStatus;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}

export class LeadCompanyDto {
  @ApiProperty({ format: 'uuid' })
  distributorId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  slug!: string;
}

export class LeadDetailDto extends LeadSummaryDto {
  @ApiProperty({ nullable: true, type: String })
  message!: string | null;

  @ApiProperty({
    description: 'El cuerpo completo que llegó, con todos sus campos',
    type: 'object',
    additionalProperties: true,
  })
  formPayload!: Record<string, unknown>;

  @ApiProperty({
    nullable: true,
    type: 'object',
    additionalProperties: { type: 'string' },
  })
  utm!: Record<string, string> | null;

  @ApiProperty({ nullable: true, type: String })
  discardNote!: string | null;

  @ApiProperty({
    type: LeadCompanyDto,
    nullable: true,
    description: 'La empresa creada desde el lead (sólo si es cliente)',
  })
  company!: LeadCompanyDto | null;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  onboardingId!: string | null;

  @ApiProperty({
    type: [LeadRepeatedDto],
    description:
      'Otros leads con el mismo correo o teléfono («ya nos escribió antes»)',
  })
  repeated!: LeadRepeatedDto[];

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;
}

export class LeadEventDto {
  @ApiProperty({ format: 'uuid' })
  eventId!: string;

  @ApiProperty({ enum: LeadEventType })
  type!: LeadEventType;

  @ApiProperty({ enum: LeadStatus, nullable: true })
  fromStatus!: LeadStatus | null;

  @ApiProperty({ enum: LeadStatus, nullable: true })
  toStatus!: LeadStatus | null;

  @ApiProperty({ nullable: true, type: String })
  note!: string | null;

  @ApiProperty({ nullable: true, type: 'object', additionalProperties: true })
  payload!: Record<string, unknown> | null;

  @ApiProperty({
    type: LeadPersonDto,
    nullable: true,
    description: '`null`: lo hizo el sistema',
  })
  actor!: LeadPersonDto | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}

export class LeadEventListResponseDto {
  @ApiProperty({ type: [LeadEventDto] })
  items!: LeadEventDto[];

  @ApiProperty()
  total!: number;
}

export class LeadOnboardingDraftDto {
  @ApiProperty({ format: 'uuid' })
  leadId!: string;

  @ApiProperty({
    description: 'La empresa; si no la dijo, el nombre de quien escribió',
  })
  companyName!: string;

  @ApiProperty({ nullable: true, type: String })
  city!: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Correo del primer administrador',
  })
  adminEmail!: string | null;

  @ApiProperty({ description: 'Nombre del primer administrador' })
  adminName!: string;

  @ApiProperty({ nullable: true, type: String })
  adminPhone!: string | null;
}

export class LeadIngestResponseDto {
  @ApiProperty({ format: 'uuid' })
  leadId!: string;

  @ApiProperty({
    description:
      '`true`: lead nuevo (201); `false`: se sumó a uno abierto (200)',
  })
  created!: boolean;
}
