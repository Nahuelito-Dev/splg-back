import type { EventEmitter2 } from '@nestjs/event-emitter';
import { DistributorService } from '../distributor/distributor.service';
import { DistributorStatus } from '../distributor/entities/distributor.entity';
import { RedisService } from '../redis/redis.service';
import { DocumentReadingCron } from './document-reading.cron';
import {
  DocumentReadingRunnerService,
  DocumentReadingRunResult,
} from './document-reading-runner.service';
import { DocumentReadingSettingsService } from './document-reading-settings.service';
import { empresasDePrueba } from '../process-run/testing/empresas-de-prueba';
import {
  dentroDeCorrida,
  nuevaCorrida,
} from '../process-run/process-run.context';
import type { ModuloKey } from '../platform/modules/catalogo-de-modulos';

const result = (
  overrides: Partial<DocumentReadingRunResult> = {},
): DocumentReadingRunResult => ({
  distributors: 1,
  read: 1,
  duplicates: 0,
  failed: 0,
  skipped: 0,
  budgetReached: 0,
  ...overrides,
});
const settings = {
  enabled: true,
  frequencyMinutes: 15,
  batchSize: 20,
  maxAttempts: 3,
  monthlyBudgetUsd: 20,
  typesMask: 255,
};

describe('DocumentReadingCron', () => {
  let runner: { disponible: boolean; run: jest.Mock };
  let params: { parametros: jest.Mock };
  let distributors: { findAll: jest.Mock };
  let redis: { get: jest.Mock; setex: jest.Mock; withLock: jest.Mock };
  let events: { emit: jest.Mock };
  let cron: DocumentReadingCron;
  /** Empresas a las que la plataforma les deshabilitó el lector. */
  let sinLector: Set<string>;
  let kit: ReturnType<typeof empresasDePrueba>;

  beforeEach(() => {
    runner = { disponible: true, run: jest.fn().mockResolvedValue(result()) };
    params = { parametros: jest.fn().mockResolvedValue(settings) };
    distributors = {
      findAll: jest.fn().mockResolvedValue([
        { distributorId: 'd1', status: DistributorStatus.ACTIVE },
        { distributorId: 'd2', status: DistributorStatus.SUSPENDED },
      ]),
    };
    redis = {
      get: jest.fn().mockResolvedValue(null),
      setex: jest.fn().mockResolvedValue(undefined),
      withLock: jest.fn(
        (
          _key: string,
          _ttl: number,
          fn: () => Promise<DocumentReadingRunResult>,
        ) => fn().then((valor) => ({ obtenido: true, valor })),
      ),
    };
    sinLector = new Set();
    events = { emit: jest.fn() };
    cron = new DocumentReadingCron(
      runner as unknown as DocumentReadingRunnerService,
      params as unknown as DocumentReadingSettingsService,
      redis as unknown as RedisService,
      (kit = empresasDePrueba({
        distribuidoras: distributors as unknown as Pick<
          DistributorService,
          'findAll'
        >,
        habilitado: (id: string, modulo: ModuloKey) =>
          !(modulo === 'document_reading' && sinLector.has(id)),
      })).empresas,
      events as unknown as EventEmitter2,
    );
  });

  const correr = async (fn: () => Promise<unknown>) => {
    const corrida = nuevaCorrida();
    await dentroDeCorrida(corrida, fn);
    return corrida;
  };

  it('salta todo si no hay lector disponible', async () => {
    runner.disponible = false;
    await expect(cron.ejecutarSinCerrojo()).resolves.toEqual(
      result({ distributors: 0, read: 0 }),
    );
    expect(distributors.findAll).not.toHaveBeenCalled();
  });

  it('sin lector disponible queda saltada pero no «sin trabajo»; sin empresas con el lector queda sin trabajo', async () => {
    runner.disponible = false;
    const sinProveedor = await correr(() => cron.ejecutarSinCerrojo());
    expect(sinProveedor).toMatchObject({ skipped: true, idle: false });
    runner.disponible = true;
    params.parametros.mockResolvedValue({ ...settings, enabled: false });
    const sinEmpresas = await correr(() => cron.ejecutarSinCerrojo());
    expect(sinEmpresas).toMatchObject({ skipped: true, idle: true });
  });

  it('sin cerrojo queda saltada pero no «sin trabajo»', async () => {
    redis.withLock.mockResolvedValue({ obtenido: false });
    const corrida = await correr(() => cron.ejecutar());
    expect(corrida).toMatchObject({ skipped: true, idle: false });
  });

  it('salta distribuidoras inactivas o con la opción apagada', async () => {
    params.parametros.mockResolvedValue({ ...settings, enabled: false });
    await cron.ejecutarSinCerrojo();
    expect(params.parametros).toHaveBeenCalledTimes(1);
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('respeta la frecuencia y guarda la marca al correr', async () => {
    const ahora = new Date('2026-11-05T12:00:00Z');
    redis.get.mockResolvedValue(String(ahora.getTime() - 14 * 60_000));
    await cron.ejecutarSinCerrojo(ahora);
    expect(runner.run).not.toHaveBeenCalled();
    redis.get.mockResolvedValue(String(ahora.getTime() - 15 * 60_000));
    await cron.ejecutarSinCerrojo(ahora);
    expect(runner.run).toHaveBeenCalledWith('d1');
    expect(redis.setex).toHaveBeenCalledWith(
      'document-reading:ultima:d1',
      31 * 24 * 60 * 60,
      String(ahora.getTime()),
    );
  });

  it('un error de una distribuidora no corta las demás', async () => {
    distributors.findAll.mockResolvedValue([
      { distributorId: 'd1', status: DistributorStatus.ACTIVE },
      { distributorId: 'd2', status: DistributorStatus.ACTIVE },
    ]);
    runner.run
      .mockRejectedValueOnce(new Error('falló d1'))
      .mockResolvedValueOnce(result({ duplicates: 2 }));
    await expect(cron.ejecutarSinCerrojo()).resolves.toMatchObject({
      distributors: 1,
      duplicates: 2,
    });
    expect(runner.run).toHaveBeenCalledTimes(2);
  });

  describe('aviso del tope mensual', () => {
    const ahora = new Date('2026-12-12T12:00:00Z');
    const avisos = () =>
      events.emit.mock.calls.map(
        ([, e]) =>
          e as {
            distributorId: string | null;
            kind: string;
            title: string;
            body: string;
            link: { entity: string; id: string };
            dedupeKey: string;
          },
      );

    it('al llegar al tope avisa a la plataforma, con el nombre de la empresa y un aviso por empresa y mes', async () => {
      distributors.findAll.mockResolvedValue([
        {
          distributorId: 'd1',
          name: 'Gas del Sur',
          status: DistributorStatus.ACTIVE,
        },
      ]);
      runner.run.mockResolvedValue(result({ budgetReached: 1 }));
      await cron.ejecutarSinCerrojo(ahora);
      expect(avisos()).toHaveLength(1);
      expect(avisos()[0]).toMatchObject({
        distributorId: null,
        kind: 'document_reading_budget_reached',
        link: { entity: 'company', id: 'd1' },
        dedupeKey: 'document-reading-budget:d1:2026-12',
      });
      expect(avisos()[0].title).toContain('Gas del Sur');
      expect(avisos()[0].body).toContain('US$ 20');
    });

    it('cada mes tiene su propia clave', async () => {
      distributors.findAll.mockResolvedValue([
        { distributorId: 'd1', status: DistributorStatus.ACTIVE },
      ]);
      runner.run.mockResolvedValue(result({ budgetReached: 1 }));
      await cron.ejecutarSinCerrojo(ahora);
      await cron.ejecutarSinCerrojo(new Date('2027-01-05T12:00:00Z'));
      expect(avisos().map((a) => a.dedupeKey)).toEqual([
        'document-reading-budget:d1:2026-12',
        'document-reading-budget:d1:2027-01',
      ]);
    });

    it('sin llegar al tope no avisa', async () => {
      distributors.findAll.mockResolvedValue([
        { distributorId: 'd1', status: DistributorStatus.ACTIVE },
      ]);
      await cron.ejecutarSinCerrojo(ahora);
      expect(events.emit).not.toHaveBeenCalled();
    });
  });

  it('suma los contadores de cada corrida', async () => {
    distributors.findAll.mockResolvedValue([
      { distributorId: 'd1', status: DistributorStatus.ACTIVE },
      { distributorId: 'd2', status: DistributorStatus.ACTIVE },
    ]);
    runner.run
      .mockResolvedValueOnce(result({ read: 2 }))
      .mockResolvedValueOnce(
        result({ failed: 3, skipped: 4, budgetReached: 1 }),
      );
    await expect(cron.ejecutarSinCerrojo()).resolves.toEqual({
      distributors: 2,
      read: 3,
      duplicates: 0,
      failed: 3,
      skipped: 4,
      budgetReached: 1,
    });
  });

  it('sin cerrojo queda saltada y no procesa', async () => {
    redis.withLock.mockResolvedValue({ obtenido: false });
    await expect(cron.ejecutar()).resolves.toBeUndefined();
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('con el lector deshabilitado por la plataforma no procesa la cola de esa empresa y sí la de otra', async () => {
    distributors.findAll.mockResolvedValue([
      { distributorId: 'd1', status: DistributorStatus.ACTIVE },
      { distributorId: 'd2', status: DistributorStatus.ACTIVE },
    ]);
    sinLector.add('d1');
    await cron.ejecutarSinCerrojo();
    expect(runner.run).toHaveBeenCalledTimes(1);
    expect(runner.run).toHaveBeenCalledWith('d2');
    // Ni siquiera lee su llave ni gasta la marca de frecuencia.
    expect(params.parametros).not.toHaveBeenCalledWith('d1');
    expect(redis.setex).not.toHaveBeenCalledWith(
      'document-reading:ultima:d1',
      expect.any(Number),
      expect.any(String),
    );
  });

  it('al volver a habilitarlo retoma la cola en la corrida siguiente', async () => {
    sinLector.add('d1');
    await cron.ejecutarSinCerrojo();
    expect(runner.run).not.toHaveBeenCalled();
    sinLector.delete('d1');
    // El PUT de la plataforma invalida la caché del acceso.
    await kit.acceso.invalidar('d1');
    await cron.ejecutarSinCerrojo();
    expect(runner.run).toHaveBeenCalledWith('d1');
  });

  it('si el lector se apaga después de elegir la empresa, no lee (re-consulta sin caché)', async () => {
    params.parametros.mockImplementation((id: string) => {
      sinLector.add(id);
      return Promise.resolve(settings);
    });
    await cron.ejecutarSinCerrojo();
    expect(params.parametros).toHaveBeenCalledWith('d1');
    expect(runner.run).not.toHaveBeenCalled();
  });
});
