import { ForbiddenException } from '@nestjs/common';
import { CODIGOS_DE_ERROR, conCodigo } from '../../common/errors/con-codigo';

/** El 403 de un cliente vetado que quiere operar con la empresa que lo vetó. */
export function clienteVetado(): ForbiddenException {
  return conCodigo(
    ForbiddenException,
    403,
    'Esta distribuidora no te permite operar con ella. Comunicate con la distribuidora si creés que es un error.',
    CODIGOS_DE_ERROR.CUSTOMER_VETOED_IN_DISTRIBUTOR,
  );
}
