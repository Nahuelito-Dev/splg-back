import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { OnEvent } from '@nestjs/event-emitter';
import { EntityManager, Repository } from 'typeorm';
import { MaintenancePlan } from './entities/maintenance-plan.entity';
import { BASE_PLAN_DEFINITIONS } from './domain/base-plans';
import {
  DistribuidoraCreadaEvent,
  EVENTO_DISTRIBUIDORA_CREADA,
} from '../distributor/events/distribuidora-creada.event';

/**
 * Siembra los planes base de flota (seguro, VTV, licencia, service) cuando se
 * da de alta una distribuidora. Escucha el evento en vez de que
 * `DistributorService.create` llame a `fleet` directo (CONVENCIONES §4): así
 * `distributor` no depende de `fleet`.
 *
 * Las distribuidoras que ya existían antes de este módulo las siembra la
 * migración `SembrarPlanesBaseDeFlota` (backfill, una sola vez). Este listener
 * es idempotente igual: si por lo que sea ya tiene planes, no hace nada.
 */
@Injectable()
export class FleetPlanSeedListener {
  private readonly logger = new Logger(FleetPlanSeedListener.name);

  constructor(
    @InjectRepository(MaintenancePlan)
    private readonly plans: Repository<MaintenancePlan>,
  ) {}

  /**
   * Los planes base, con el `manager` de quien llama (el alta guiada los crea
   * en su transacción). Devuelve cuántos sembró: 0 si ya tenía.
   */
  async sembrar(
    manager: EntityManager,
    distributorId: string,
  ): Promise<number> {
    const planes = manager.getRepository(MaintenancePlan);
    if ((await planes.count({ where: { distributorId } })) > 0) return 0;
    const nuevos = BASE_PLAN_DEFINITIONS.map((definicion) =>
      planes.create({
        ...definicion,
        distributorId,
        carType: null,
        isActive: true,
      }),
    );
    await planes.save(nuevos);
    return nuevos.length;
  }

  @OnEvent(EVENTO_DISTRIBUIDORA_CREADA)
  async handle(evento: DistribuidoraCreadaEvent): Promise<void> {
    if (evento.datosBaseSembrados) return;
    const sembrados = await this.sembrar(
      this.plans.manager,
      evento.distributorId,
    );
    if (sembrados > 0) {
      this.logger.log(
        `Sembrados ${sembrados} planes base de flota para la distribuidora ${evento.distributorId}`,
      );
    }
  }
}
