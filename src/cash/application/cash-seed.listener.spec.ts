import type { DataSource, EntityManager } from 'typeorm';
import { DistribuidoraCreadaEvent } from '../../distributor/events/distribuidora-creada.event';
import type { CashBoxService } from './cash-box.service';
import { CashSeedListener } from './cash-seed.listener';

describe('CashSeedListener', () => {
  const manager = {} as EntityManager;
  const cajas = { asegurarCajaCentral: jest.fn().mockResolvedValue(undefined) };
  const transaction = jest.fn((fn: (m: EntityManager) => Promise<void>) =>
    fn(manager),
  );
  const listener = new CashSeedListener(
    { transaction } as unknown as DataSource,
    cajas as unknown as CashBoxService,
  );

  beforeEach(() => jest.clearAllMocks());

  it('asegura la caja central de la distribuidora nueva en una transacción', async () => {
    await listener.handle(new DistribuidoraCreadaEvent('d1'));
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(cajas.asegurarCajaCentral).toHaveBeenCalledWith(manager, 'd1');
  });

  it('si el alta ya sembró los datos base, no hace nada', async () => {
    await listener.handle(new DistribuidoraCreadaEvent('d1', true));
    expect(transaction).not.toHaveBeenCalled();
  });

  it('sembrar usa el manager de quien llama, sin abrir otra transacción', async () => {
    const otro = {} as EntityManager;
    await listener.sembrar(otro, 'd2');
    expect(cajas.asegurarCajaCentral).toHaveBeenCalledWith(otro, 'd2');
    expect(transaction).not.toHaveBeenCalled();
  });
});
