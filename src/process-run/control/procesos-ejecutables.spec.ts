import type { DiscoveryService } from '@nestjs/core';
import { MetadataScanner } from '@nestjs/core';
import { ProcessName } from '../domain/process-catalog';
import { ConRegistro } from '../process-run.recorder';
import { ProcesosEjecutables } from './procesos-ejecutables';

class CronDePrueba {
  llamadas = 0;

  @ConRegistro(ProcessName.FLEET_ALERTS)
  avisar(): Promise<number> {
    this.llamadas += 1;
    return Promise.resolve(this.llamadas);
  }

  sinRegistro(): Promise<void> {
    return Promise.resolve();
  }
}

describe('ProcesosEjecutables (D-O4: la corrida manual usa el mismo método que el cron)', () => {
  const armar = (instancias: unknown[]) => {
    const ejecutables = new ProcesosEjecutables(
      {
        getProviders: () => instancias.map((instance) => ({ instance })),
      } as unknown as DiscoveryService,
      new MetadataScanner(),
    );
    ejecutables.onApplicationBootstrap();
    return ejecutables;
  };

  it('encuentra el método de cada proceso por su @ConRegistro y lo corre sobre su instancia', async () => {
    const cron = new CronDePrueba();
    const ejecutables = armar([cron, null, 'texto', {}, Object.create(null)]);
    const correr = ejecutables.de(ProcessName.FLEET_ALERTS);
    expect(correr).not.toBeNull();
    await correr?.();
    expect(cron.llamadas).toBe(1);
  });

  it('un proceso sin método registrado no se puede correr', () => {
    const ejecutables = armar([new CronDePrueba()]);
    expect(ejecutables.de(ProcessName.STOCK_LOW_ALERT)).toBeNull();
  });

  it('registrar agrega o reemplaza el método de un proceso', async () => {
    const ejecutables = armar([]);
    const fn = jest.fn().mockResolvedValue(1);
    ejecutables.registrar(ProcessName.STOCK_LOW_ALERT, fn);
    await ejecutables.de(ProcessName.STOCK_LOW_ALERT)?.();
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
