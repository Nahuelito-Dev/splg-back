import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { RoleType } from '../../common/constants/role-type.enum';

export class RemovedByUserDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ nullable: true })
  fullName!: string | null;
}

export class RemovedUserItemDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ nullable: true })
  fullName!: string | null;

  @ApiProperty({ nullable: true })
  email!: string | null;

  @ApiProperty({ nullable: true })
  phoneNumber!: string | null;

  @ApiProperty({ enum: [RoleType.DELIVERY, RoleType.ADMIN] })
  role!: RoleType.DELIVERY | RoleType.ADMIN;

  @ApiPropertyOptional({ nullable: true })
  photoUrl?: string | null;

  @ApiProperty({ format: 'date-time' })
  removedAt!: Date;

  @ApiProperty({ type: RemovedByUserDto, nullable: true })
  removedBy!: RemovedByUserDto | null;

  @ApiProperty({ format: 'uuid', nullable: true })
  employeeId!: string | null;

  @ApiProperty()
  canRestore!: boolean;

  @ApiProperty({ nullable: true, example: 'PLAN_LIMIT_REACHED' })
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
