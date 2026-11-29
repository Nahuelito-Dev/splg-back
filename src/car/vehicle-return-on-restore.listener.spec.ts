import { EntityManager } from 'typeorm';
import { ChoferRestauradoEvent } from '../delivery/events/chofer-restaurado.event';
import { VehicleAssignmentService } from './vehicle-assignment.service';
import { VehicleReturnOnRestoreListener } from './vehicle-return-on-restore.listener';

describe('VehicleReturnOnRestoreListener', () => {
  it('le devuelve el vehículo al chofer restaurado, por la transacción de la restauración', async () => {
    const vehicleAssignments = {
      reabrirLaLiberadaPorBaja: jest.fn().mockResolvedValue(undefined),
    };
    const listener = new VehicleReturnOnRestoreListener(
      vehicleAssignments as unknown as VehicleAssignmentService,
    );
    const manager = {} as EntityManager;
    const baja = new Date('2026-11-20T10:00:00Z');

    await listener.handle(new ChoferRestauradoEvent('dl1', baja, manager));

    expect(vehicleAssignments.reabrirLaLiberadaPorBaja).toHaveBeenCalledWith(
      'dl1',
      baja,
      manager,
    );
  });
});
