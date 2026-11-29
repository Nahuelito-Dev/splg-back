import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { RoleType } from '../../common/constants/role-type.enum';

export class RemovedByUserDto {
  @ApiProperty({ type: String, format: 'uuid' })
  id!: string;

  @ApiProperty({ type: String, nullable: true })
  fullName!: string | null;
}

export class RemovedUserItemDto {
  @ApiProperty({ type: String, format: 'uuid' })
  id!: string;

  @ApiProperty({ type: String, nullable: true })
  fullName!: string | null;

  @ApiProperty({ type: String, nullable: true })
  email!: string | null;

  @ApiProperty({ type: String, nullable: true })
  phoneNumber!: string | null;

  @ApiProperty({ enum: [RoleType.DELIVERY, RoleType.ADMIN] })
  role!: RoleType.DELIVERY | RoleType.ADMIN;

  @ApiPropertyOptional({ type: String, nullable: true })
  photoUrl?: string | null;

  @ApiProperty({ type: Date, format: 'date-time' })
  removedAt!: Date;

  @ApiProperty({ type: RemovedByUserDto, nullable: true })
  removedBy!: RemovedByUserDto | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  employeeId!: string | null;

  @ApiProperty({ type: Boolean })
  canRestore!: boolean;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'PLAN_LIMIT_REACHED',
  })
  restoreBlockedReason!: string | null;
}

export class RemovedUsersPageDto {
  @ApiProperty({ type: RemovedUserItemDto, isArray: true })
  items!: RemovedUserItemDto[];

  @ApiProperty({ example: 42 })
  total!: number;

  @ApiProperty({ example: 1 })
  page!: number;

  @ApiProperty({ example: 20 })
  limit!: number;
}
