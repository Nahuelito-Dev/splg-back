import { BadRequestException, PipeTransform } from '@nestjs/common';
import { conCodigo } from '../common/errors/con-codigo';
import { ProcessName } from './domain/process-catalog';

const PROCESOS: ReadonlySet<string> = new Set(Object.values(ProcessName));

/** El proceso de la ruta: uno del catálogo o 400 `PROCESS_UNKNOWN`. */
export class ParseProcessPipe implements PipeTransform<unknown, ProcessName> {
  transform(valor: unknown): ProcessName {
    if (typeof valor === 'string' && PROCESOS.has(valor)) {
      return valor as ProcessName;
    }
    throw conCodigo(
      BadRequestException,
      400,
      'Ese proceso automático no existe',
      'PROCESS_UNKNOWN',
    );
  }
}
