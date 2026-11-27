import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { EmployeeService } from './employee.service';
import {
  EVENTO_USUARIO_RESTAURADO,
  UsuarioRestauradoEvent,
} from '../users/events/usuario-restaurado.event';

/**
 * Cuando se restaura un usuario con legajo, el legajo vuelve a quedar como
 * estaba antes de la baja y vinculado a la cuenta, en la MISMA transacción.
 * Inverso de `EmployeeUserRemovedListener`. No suprime errores.
 */
@Injectable()
export class EmployeeUserRestoredListener {
  constructor(private readonly employees: EmployeeService) {}

  @OnEvent(EVENTO_USUARIO_RESTAURADO, { suppressErrors: false })
  async handle(evento: UsuarioRestauradoEvent): Promise<void> {
    await this.employees.reponerPorRestauracionDeUsuario(
      evento.manager,
      evento.userId,
    );
  }
}
