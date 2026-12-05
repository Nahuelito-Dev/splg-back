import type { EntityManager } from 'typeorm';
import { JobPositionSeedListener } from './job-position-seed.listener';
import { JobPositionService } from './job-position.service';
import { DistribuidoraCreadaEvent } from '../distributor/events/distribuidora-creada.event';

describe('JobPositionSeedListener', () => {
  it('siembra los puestos base de la distribuidora recién creada', async () => {
    const positions = { sembrarBase: jest.fn().mockResolvedValue(5) };
    const listener = new JobPositionSeedListener(
      positions as unknown as JobPositionService,
    );

    await listener.handle(new DistribuidoraCreadaEvent('d1'));

    expect(positions.sembrarBase).toHaveBeenCalledWith('d1');
  });

  it('si el alta ya sembró los datos base, no hace nada; sembrar usa el manager de quien llama', async () => {
    const positions = { sembrarBase: jest.fn().mockResolvedValue(5) };
    const listener = new JobPositionSeedListener(
      positions as unknown as JobPositionService,
    );
    await listener.handle(new DistribuidoraCreadaEvent('d1', true));
    expect(positions.sembrarBase).not.toHaveBeenCalled();

    const manager = {} as EntityManager;
    expect(await listener.sembrar(manager, 'd2')).toBe(5);
    expect(positions.sembrarBase).toHaveBeenCalledWith('d2', manager);
  });
});
