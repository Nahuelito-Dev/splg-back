import type { DataSource, EntityManager, Repository } from 'typeorm';
import { DeliveryService } from '../delivery/delivery.service';
import { Car, FleetStatus } from './entities/car.entity';
import { VehicleAssignment } from './entities/vehicle-assignment.entity';
import {
  NOTA_LIBERADO_POR_BAJA,
  VehicleAssignmentService,
} from './vehicle-assignment.service';

/** Restaurar un chofer le devuelve el vehículo que su baja liberó. */
describe('VehicleAssignmentService.reabrirLaLiberadaPorBaja', () => {
  const BAJA = new Date('2026-11-20T10:00:00Z');
  let liberada: Partial<VehicleAssignment> | null;
  let auto: Partial<Car> | null;
  let carOcupado: boolean;
  let choferConOtro: boolean;
  let save: jest.Mock;
  let where: jest.Mock;
  let service: VehicleAssignmentService;

  const manager = (): EntityManager =>
    ({
      getRepository: (clase: unknown) =>
        clase === Car
          ? { findOne: () => Promise.resolve(auto) }
          : {
              createQueryBuilder: () => {
                const qb = {
                  where: (...a: unknown[]) => (where(...a), qb),
                  andWhere: (...a: unknown[]) => (where(...a), qb),
                  orderBy: () => qb,
                  getOne: () => Promise.resolve(liberada),
                };
                return qb;
              },
              exists: ({ where: w }: { where: Record<string, unknown> }) =>
                Promise.resolve('carId' in w ? carOcupado : choferConOtro),
              save,
            },
    }) as unknown as EntityManager;

  beforeEach(() => {
    liberada = {
      assignmentId: 'a1',
      carId: 'c1',
      deliveryId: 'dl1',
      releasedAt: new Date('2026-11-20T10:00:01Z'),
      releasedByUserId: 'admin',
      note: `Uso diario\n\n${NOTA_LIBERADO_POR_BAJA}`,
    };
    auto = { carId: 'c1', fleetStatus: FleetStatus.ACTIVE };
    carOcupado = false;
    choferConOtro = false;
    save = jest.fn((x: unknown) => Promise.resolve(x));
    where = jest.fn();
    service = new VehicleAssignmentService(
      {} as Repository<VehicleAssignment>,
      {} as Repository<Car>,
      {} as DataSource,
      {} as DeliveryService,
    );
  });

  it('reabre la asignación que cerró la baja y le saca la nota automática', async () => {
    await service.reabrirLaLiberadaPorBaja('dl1', BAJA, manager());
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        assignmentId: 'a1',
        releasedAt: null,
        releasedByUserId: null,
        note: 'Uso diario',
      }),
    );
  });

  it('busca sólo la liberada por la baja, desde su fecha', async () => {
    await service.reabrirLaLiberadaPorBaja('dl1', BAJA, manager());
    const textos = (where.mock.calls as [string, Record<string, unknown>][])
      .map(([sql]) => sql)
      .join(' ');
    expect(textos).toContain('a.note LIKE');
    expect(textos).toContain('a.releasedAt >= :desde');
    const filtros = (where.mock.calls as [string, Record<string, Date>][]).find(
      ([sql]) => sql.includes(':desde'),
    )?.[1];
    expect(filtros?.desde.getTime()).toBe(BAJA.getTime() - 1000);
  });

  it.each([
    ['otro chofer ya usa el vehículo', () => (carOcupado = true)],
    ['el chofer ya tiene otro vehículo', () => (choferConOtro = true)],
    [
      'el vehículo quedó inmovilizado',
      () => (auto = { carId: 'c1', fleetStatus: FleetStatus.GROUNDED }),
    ],
    ['el vehículo ya no existe', () => (auto = null)],
  ])('no lo devuelve si %s (queda en el log)', async (_caso, preparar) => {
    preparar();
    await service.reabrirLaLiberadaPorBaja('dl1', BAJA, manager());
    expect(save).not.toHaveBeenCalled();
  });

  it('si la baja no le liberó ningún vehículo, no hace nada', async () => {
    liberada = null;
    await service.reabrirLaLiberadaPorBaja('dl1', BAJA, manager());
    expect(save).not.toHaveBeenCalled();
  });
});
