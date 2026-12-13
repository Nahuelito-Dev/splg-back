import type { EntityManager } from 'typeorm';
import { DistribuidoraCreadaEvent } from '../../distributor/events/distribuidora-creada.event';
import { WarehouseSeedListener } from './warehouse-seed.listener';
import type { WarehouseService } from './warehouse.service';

describe('WarehouseSeedListener', () => {
  const warehouses = {
    asegurarPredeterminado: jest.fn().mockResolvedValue(undefined),
  };
  const listener = new WarehouseSeedListener(
    warehouses as unknown as WarehouseService,
  );

  beforeEach(() => jest.clearAllMocks());

  it('asegura el depósito predeterminado de la distribuidora nueva', async () => {
    await listener.handle(new DistribuidoraCreadaEvent('d1'));
    expect(warehouses.asegurarPredeterminado).toHaveBeenCalledWith('d1');
  });

  it('si el alta ya sembró los datos base, no hace nada', async () => {
    await listener.handle(new DistribuidoraCreadaEvent('d1', true));
    expect(warehouses.asegurarPredeterminado).not.toHaveBeenCalled();
  });

  it('sembrar usa el manager de quien llama', async () => {
    const manager = {} as EntityManager;
    await listener.sembrar(manager, 'd2');
    expect(warehouses.asegurarPredeterminado).toHaveBeenCalledWith(
      'd2',
      manager,
    );
  });
});
