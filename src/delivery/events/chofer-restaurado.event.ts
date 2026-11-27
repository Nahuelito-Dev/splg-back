import { EntityManager } from 'typeorm';

/** Nombre del evento de la restauración de un chofer (`UsersService.restore`). */
export const EVENTO_CHOFER_RESTAURADO = 'chofer.restaurado';

/**
 * Se está restaurando un chofer dado de baja. Quien tenga que reaccionar (hoy:
 * `car`, que le devuelve el vehículo que la baja liberó) lo escucha acá. Se
 * emite con `emitAsync` y los oyentes escriben con `manager`, la transacción de
 * la restauración. `bajaAt` es cuándo se lo dio de baja.
 */
export class ChoferRestauradoEvent {
  constructor(
    readonly deliveryId: string,
    readonly bajaAt: Date,
    readonly manager: EntityManager,
  ) {}
}
