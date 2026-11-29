import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsPositive,
  IsString,
  Max,
  MaxLength,
} from 'class-validator';
import { PaginationDto } from '../../common/dtos/pagination.dto';
import { RoleType } from '../../common/constants/role-type.enum';

/** Filtros del historial de bajas del personal de una distribuidora. */
export class QueryRemovedUsersDto extends PaginationDto {
  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @IsInt()
  @IsPositive()
  @Type(() => Number)
  @Max(100)
  limit?: number = 20;

  @ApiPropertyOptional({ enum: [RoleType.DELIVERY, RoleType.ADMIN] })
  @IsOptional()
  @IsIn([RoleType.DELIVERY, RoleType.ADMIN])
  role?: RoleType.DELIVERY | RoleType.ADMIN;

  @ApiPropertyOptional({
    description:
      'Nombre, correo o teléfono. Los comodines de SQL se buscan literalmente.',
    maxLength: 120,
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
}
