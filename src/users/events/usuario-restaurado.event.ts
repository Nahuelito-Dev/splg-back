import { EntityManager } from 'typeorm';

/** Nombre del evento de la restauración de un usuario (`UsersService.restore`). */
export const EVENTO_USUARIO_RESTAURADO = 'usuario.restaurado';

/**
 * Se está restaurando un usuario dado de baja. Se emite con `emitAsync` dentro
 * de la transacción de la restauración: quien escuche (hoy `employee`, que
 * devuelve el legajo como estaba) escribe con `manager` y si falla todo se
 * revierte. Es el inverso de `usuario.dado-de-baja`.
 */
export class UsuarioRestauradoEvent {
  constructor(
    readonly userId: string,
    readonly manager: EntityManager,
  ) {}
}
