import { FUNCION_CBU } from '../1795000000390-PagoDelSeguroPorTransferencia';
import { CREAR_ES_CUIL_VALIDO, CREAR_ES_CUIT_VALIDO } from './funciones-cuit';

/**
 * Las funciones que usan los `@Check` de las entidades. Las crean las
 * migraciones; una base que arma el esquema desde las entidades (la de los
 * tests de integración) las necesita antes de sincronizar.
 */
export const FUNCIONES_DE_LOS_CHECKS: readonly string[] = [
  CREAR_ES_CUIT_VALIDO,
  CREAR_ES_CUIL_VALIDO,
  FUNCION_CBU,
];
