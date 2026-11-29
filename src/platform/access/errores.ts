import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { CODIGOS_DE_ERROR, conCodigo } from '../../common/errors/con-codigo';

export const MENSAJE_MODULO_DESHABILITADO =
  'Esta función no está disponible para la distribuidora';

/** 403 de un endpoint o proceso de un módulo que la empresa no tiene habilitado. */
export function moduloDeshabilitado(): ForbiddenException {
  return conCodigo(
    ForbiddenException,
    403,
    MENSAJE_MODULO_DESHABILITADO,
    CODIGOS_DE_ERROR.MODULE_DISABLED,
  );
}

/** 400 de una clave de módulo que no está en el catálogo. */
export function moduloDesconocido(): BadRequestException {
  return conCodigo(
    BadRequestException,
    400,
    'El módulo indicado no existe',
    CODIGOS_DE_ERROR.MODULE_UNKNOWN,
  );
}

export const MENSAJE_EMPRESA_SUSPENDIDA =
  'La distribuidora está suspendida: por ahora no puede operar. Comunicate con la plataforma';

/**
 * 403 de una request de una empresa que la plataforma suspendió (o dio de
 * baja): `AccesoDeLaEmpresa` la da `blocked`. No es 401: la sesión de quien
 * llama sigue siendo válida, lo que no opera es la empresa.
 */
export function empresaSuspendida(): ForbiddenException {
  return conCodigo(
    ForbiddenException,
    403,
    MENSAJE_EMPRESA_SUSPENDIDA,
    CODIGOS_DE_ERROR.COMPANY_SUSPENDED,
  );
}
