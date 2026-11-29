import { ApiHideProperty, OmitType, PartialType } from '@nestjs/swagger';
import { IsOptional } from 'class-validator';
import { CreateDistributorDto } from './create-distributor.dto';

/**
 * El `slug` es el identificador estable del tenant: no se cambia por update
 * (rompería resolución por header/subdominio y referencias). El estado tampoco:
 * suspender, reactivar o pasar a prueba va por
 * `POST /v3/platform/companies/:id/status` (con motivo e historial). Todo lo
 * demás es editable.
 */
export class UpdateDistributorDto extends PartialType(
  OmitType(CreateDistributorDto, ['slug', 'status'] as const),
) {
  /**
   * No es parte del contrato: se declara sólo para que la validación no lo
   * descarte como «propiedad desconocida» y el servicio responda el 400
   * `USE_COMPANY_STATUS_ENDPOINT`, que le dice a quien llama adónde ir.
   */
  @ApiHideProperty()
  @IsOptional()
  status?: unknown;
}
