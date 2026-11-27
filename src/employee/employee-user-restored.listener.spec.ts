import { EntityManager } from 'typeorm';
import { UsuarioRestauradoEvent } from '../users/events/usuario-restaurado.event';
import { EmployeeUserRestoredListener } from './employee-user-restored.listener';
import { EmployeeService } from './employee.service';

describe('EmployeeUserRestoredListener', () => {
  it('devuelve el legajo del usuario restaurado, por la transacción de la restauración', async () => {
    const employees = {
      reponerPorRestauracionDeUsuario: jest.fn().mockResolvedValue(undefined),
    };
    const listener = new EmployeeUserRestoredListener(
      employees as unknown as EmployeeService,
    );
    const manager = {} as EntityManager;

    await listener.handle(new UsuarioRestauradoEvent('u1', manager));

    expect(employees.reponerPorRestauracionDeUsuario).toHaveBeenCalledWith(
      manager,
      'u1',
    );
  });
});
