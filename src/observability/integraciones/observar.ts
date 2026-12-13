import type {
  IntegracionObservada,
  OpcionesDeObservacion,
} from './integracion-observada';
import type { Integracion } from './integraciones';

/**
 * `observar` de `IntegracionObservada` si el adaptador la recibió; si no (un
 * adaptador armado a mano en una prueba), corre la función tal cual. Así
 * observar es opcional para quien construye el adaptador, y nunca cambia lo
 * que éste devuelve o lanza.
 */
export function observarSiHay<T>(
  observada: IntegracionObservada | undefined,
  integracion: Integracion,
  operacion: string,
  distributorId: string | null,
  fn: () => Promise<T>,
  opciones?: OpcionesDeObservacion<T>,
): Promise<T> {
  return observada
    ? observada.observar(integracion, operacion, distributorId, fn, opciones)
    : fn();
}
