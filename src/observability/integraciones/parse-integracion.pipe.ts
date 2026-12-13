import { BadRequestException, PipeTransform } from '@nestjs/common';
import { conCodigo } from '../../common/errors/con-codigo';
import { esIntegracion, type Integracion } from './integraciones';

/** La integración de la ruta: una del vocabulario o 400 `INTEGRATION_UNKNOWN`. */
export class ParseIntegracionPipe
  implements PipeTransform<unknown, Integracion>
{
  transform(valor: unknown): Integracion {
    if (esIntegracion(valor)) return valor;
    throw conCodigo(
      BadRequestException,
      400,
      'Ese servicio externo no existe',
      'INTEGRATION_UNKNOWN',
    );
  }
}
