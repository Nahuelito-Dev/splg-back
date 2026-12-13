import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import {
  CATEGORIAS_DE_AVISO,
  type CategoriaDeAviso,
} from '../categorias-de-avisos';
import { QueryAdminNotificationsDto } from './query-admin-notifications.dto';

const DESCRIPCION_DEL_TEMA =
  'Sólo los avisos de ese tema: `processes`, `leads`, `support`, `companies`, `integrations` u `operations`';

export class QueryAdminNotificationsV3Dto extends QueryAdminNotificationsDto {
  @ApiPropertyOptional({
    enum: CATEGORIAS_DE_AVISO,
    description: `${DESCRIPCION_DEL_TEMA}. Se combina con \`unread\` y la paginación`,
  })
  @IsOptional()
  @IsIn(CATEGORIAS_DE_AVISO)
  category?: CategoriaDeAviso;
}

export class ReadAllQueryV3Dto {
  @ApiPropertyOptional({
    enum: CATEGORIAS_DE_AVISO,
    description: `${DESCRIPCION_DEL_TEMA}. Sin el parámetro se marcan todos`,
  })
  @IsOptional()
  @IsIn(CATEGORIAS_DE_AVISO)
  category?: CategoriaDeAviso;
}
