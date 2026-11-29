import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { VehicleAssignmentService } from './vehicle-assignment.service';
import {
  ChoferRestauradoEvent,
  EVENTO_CHOFER_RESTAURADO,
} from '../delivery/events/chofer-restaurado.event';

/**
 * Le devuelve al chofer restaurado el vehículo que su baja liberó, dentro de la
 * transacción de la restauración. Inverso de `VehicleReleaseOnBajaListener`. No
 * suprime errores: si falla, la restauración se revierte.
 */
@Injectable()
export class VehicleReturnOnRestoreListener {
  constructor(private readonly vehicleAssignments: VehicleAssignmentService) {}

  @OnEvent(EVENTO_CHOFER_RESTAURADO, { suppressErrors: false })
  async handle(evento: ChoferRestauradoEvent): Promise<void> {
    await this.vehicleAssignments.reabrirLaLiberadaPorBaja(
      evento.deliveryId,
      evento.bajaAt,
      evento.manager,
    );
  }
}
