/**
 * Un ingreso nuevo de la cuenta cerró sus otras sesiones (`replaced`). Se emite
 * con la transacción ya confirmada; lo escucha `SocketSesionesService`, que
 * corta los sockets de esas sesiones con `session:replaced`.
 */
export const EVENTO_SESIONES_REEMPLAZADAS = 'sesion.reemplazadas';

export class SesionesReemplazadasEvent {
  constructor(
    readonly userId: string,
    readonly sessionIds: readonly string[],
  ) {}
}
