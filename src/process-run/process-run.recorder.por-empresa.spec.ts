import { Repository } from 'typeorm';
import type { PausasDeProcesos } from './control/pausas-de-procesos';
import {
  ProcessName,
  ProcessRunStatus,
  RunTrigger,
} from './domain/process-catalog';
import { ProcessRun } from './entities/process-run.entity';
import type {
  EstadoPorEmpresaService,
  LotePorEmpresa,
} from './por-empresa/estado-por-empresa.service';
import {
  anotarEmpresa,
  conCorridaManual,
  esCorridaManual,
  type FilaPorEmpresa,
} from './process-run.context';
import { ProcessRunRecorder } from './process-run.recorder';

const fila = (
  distributorId: string,
  estado: FilaPorEmpresa['estado'],
  extra: Partial<FilaPorEmpresa> = {},
): FilaPorEmpresa => ({
  distributorId,
  estado,
  startedAt: new Date('2026-12-02T12:00:00Z'),
  durationMs: 5,
  counters: {},
  error: null,
  circuitOpenUntil: null,
  actividad: false,
  recuperada: false,
  ...extra,
});

function armar(
  opciones: {
    pausado?: ProcessName[];
    fallaAlPublicar?: boolean;
    sinBase?: boolean;
  } = {},
) {
  const insertados: Record<string, unknown>[] = [];
  const cierres: Record<string, unknown>[] = [];
  const borrados: unknown[] = [];
  const qb = {
    insert: jest.fn().mockReturnThis(),
    values: jest.fn().mockImplementation(function (
      this: unknown,
      v: Record<string, unknown>,
    ) {
      insertados.push(v);
      return this;
    }),
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockImplementation(function (
      this: unknown,
      v: Record<string, unknown>,
    ) {
      cierres.push(v);
      return this;
    }),
    delete: jest.fn().mockImplementation(function (this: unknown) {
      borrados.push(1);
      return this;
    }),
    where: jest.fn().mockReturnThis(),
    execute: jest.fn(() =>
      opciones.sinBase
        ? Promise.reject(new Error('base caída'))
        : Promise.resolve({}),
    ),
  };
  const lotes: LotePorEmpresa[] = [];
  const porEmpresa = {
    publicar: jest.fn((lote: LotePorEmpresa) => {
      if (opciones.fallaAlPublicar) throw new Error('cola rota');
      lotes.push(lote);
    }),
  };
  const pausas = {
    delProceso: jest.fn((proceso: ProcessName) =>
      Promise.resolve(
        opciones.pausado?.includes(proceso) ? { process: proceso } : null,
      ),
    ),
  };
  const recorder = new ProcessRunRecorder(
    { createQueryBuilder: () => qb } as unknown as Repository<ProcessRun>,
    pausas as unknown as PausasDeProcesos,
    porEmpresa as unknown as EstadoPorEmpresaService,
  );
  return { recorder, insertados, cierres, borrados, lotes, porEmpresa, pausas };
}

describe('ProcessRunRecorder: pausa global, corrida manual y filas por empresa (DISENO-OBSERVABILIDAD §5.2–§5.3)', () => {
  describe('pausa de un proceso entero', () => {
    it('no corre el proceso y la corrida queda skipped con { paused: 1 }', async () => {
      const { recorder, cierres } = armar({
        pausado: [ProcessName.REPURCHASE_ANTICIPATE],
      });
      const fn = jest.fn().mockResolvedValue(7);
      const valor = await recorder.ejecutar(
        ProcessName.REPURCHASE_ANTICIPATE,
        null,
        fn,
      );
      expect(fn).not.toHaveBeenCalled();
      expect(valor).toBeUndefined();
      expect(cierres).toEqual([
        expect.objectContaining({
          status: ProcessRunStatus.SKIPPED,
          counters: { paused: 1 },
          error: null,
        }),
      ]);
    });

    it('otro proceso corre normal', async () => {
      const { recorder, cierres } = armar({
        pausado: [ProcessName.REPURCHASE_ANTICIPATE],
      });
      const fn = jest.fn().mockResolvedValue(7);
      await recorder.ejecutar(ProcessName.CYLINDER_RECOVERY, null, fn);
      expect(fn).toHaveBeenCalledTimes(1);
      expect(cierres[0]).toMatchObject({
        status: ProcessRunStatus.OK,
        counters: { processed: 7 },
      });
    });

    it('un proceso de alta frecuencia en pausa no deja una fila por tic', async () => {
      const { recorder, insertados, borrados } = armar({
        pausado: [ProcessName.DISPATCH_TICK],
      });
      const fn = jest.fn().mockResolvedValue(1);
      for (let i = 0; i < 5; i++) {
        await recorder.ejecutar(ProcessName.DISPATCH_TICK, null, fn);
      }
      expect(fn).not.toHaveBeenCalled();
      // Queda la primera; las demás se descartan (muestreo de los salteados).
      expect(insertados.length - borrados.length).toBe(1);
    });
  });

  describe('corrida pedida a mano', () => {
    it('usa el runId que ya se respondió, queda manual, con quién la pidió y con la empresa del reintento', async () => {
      const { recorder, insertados } = armar();
      let eraManual = false;
      await conCorridaManual(
        { runId: 'run-pedido', requestedBy: 'user-9', distributorId: 'A' },
        () =>
          recorder.ejecutar(ProcessName.REPURCHASE_ANTICIPATE, null, () => {
            eraManual = esCorridaManual();
            return Promise.resolve(1);
          }),
      );
      expect(eraManual).toBe(true);
      expect(insertados[0]).toMatchObject({
        runId: 'run-pedido',
        trigger: RunTrigger.MANUAL,
        requestedBy: 'user-9',
        distributorId: 'A',
      });
    });

    it('sólo la primera corrida del pedido toma el runId: una anidada tiene el suyo', async () => {
      const { recorder, insertados } = armar();
      await conCorridaManual(
        { runId: 'run-pedido', requestedBy: 'user-9', distributorId: null },
        () =>
          recorder.ejecutar(ProcessName.REPURCHASE_ANTICIPATE, null, () =>
            recorder.ejecutar(ProcessName.CYLINDER_RECOVERY, null, () =>
              Promise.resolve(1),
            ),
          ),
      );
      expect(insertados.map((i) => i.runId)).toEqual([
        'run-pedido',
        expect.not.stringMatching(/^run-pedido$/),
      ]);
    });
  });

  describe('filas por empresa', () => {
    it('al cerrar publica las filas con el runId de la corrida, para historial y estado', async () => {
      const { recorder, lotes, insertados } = armar();
      await recorder.ejecutar(ProcessName.REPURCHASE_ANTICIPATE, null, () => {
        anotarEmpresa(fila('A', 'failed', { error: 'roto' }));
        anotarEmpresa(
          fila('B', 'ok', { counters: { invited: 2 }, actividad: true }),
        );
        return Promise.resolve(1);
      });
      expect(lotes).toHaveLength(1);
      expect(lotes[0]).toMatchObject({
        proceso: ProcessName.REPURCHASE_ANTICIPATE,
        runId: insertados[0].runId,
      });
      expect(lotes[0].historial.map((f) => f.distributorId)).toEqual([
        'A',
        'B',
      ]);
      expect(lotes[0].estado).toHaveLength(2);
    });

    it('una corrida sin empresas no publica nada', async () => {
      const { recorder, porEmpresa } = armar();
      await recorder.ejecutar(ProcessName.FLEET_ALERTS, null, () =>
        Promise.resolve(1),
      );
      expect(porEmpresa.publicar).not.toHaveBeenCalled();
    });

    it('si el proceso revienta, igual se publican las filas de las empresas que alcanzó a recorrer', async () => {
      const { recorder, lotes } = armar();
      await expect(
        recorder.ejecutar(ProcessName.REPURCHASE_ANTICIPATE, null, () => {
          anotarEmpresa(fila('A', 'ok'));
          return Promise.reject(new Error('fatal'));
        }),
      ).rejects.toThrow('fatal');
      expect(lotes[0].historial).toHaveLength(1);
    });

    it('R2: sin poder registrar la corrida (base caída) el proceso termina igual y el estado se publica sin historial', async () => {
      const { recorder, lotes } = armar({ sinBase: true });
      const valor = await recorder.ejecutar(
        ProcessName.REPURCHASE_ANTICIPATE,
        null,
        () => {
          anotarEmpresa(fila('A', 'ok'));
          return Promise.resolve('listo');
        },
      );
      expect(valor).toBe('listo');
      expect(lotes[0]).toMatchObject({ runId: null, historial: [] });
      expect(lotes[0].estado).toHaveLength(1);
    });
  });

  describe('tics que no se registran (proceso de alta frecuencia)', () => {
    const tic = (
      recorder: ProcessRunRecorder,
      filas: FilaPorEmpresa[],
      valor: unknown = 0,
    ) =>
      recorder.ejecutar(ProcessName.ROUTE_BATCH_BUILD, null, () => {
        filas.forEach(anotarEmpresa);
        return Promise.resolve(valor);
      });

    it('todas ok y sin trabajo: no escribe nada (R1)', async () => {
      const { recorder, lotes, insertados } = armar();
      await tic(recorder, [fila('A', 'ok')]);
      expect(lotes).toHaveLength(1);
      await tic(recorder, [fila('A', 'ok'), fila('B', 'locked')]);
      expect(lotes).toHaveLength(1);
      expect(insertados).toHaveLength(1);
    });

    it('una empresa que falla: se registra una corrida suelta con su fila, y el estado', async () => {
      const { recorder, lotes, insertados, cierres } = armar();
      await tic(recorder, [fila('A', 'ok')]);
      await tic(recorder, [
        fila('A', 'failed', { error: 'roto' }),
        fila('B', 'ok'),
      ]);
      expect(insertados).toHaveLength(2);
      expect(cierres[1]).toMatchObject({ status: ProcessRunStatus.OK });
      expect(lotes[1].runId).toBe(insertados[1].runId);
      expect(lotes[1].historial.map((f) => f.distributorId)).toEqual(['A']);
      expect(lotes[1].estado.map((f) => f.distributorId)).toEqual(['A']);
    });

    it('una empresa con trabajo hecho o recuperada: sólo el estado, sin corrida ni historial', async () => {
      const { recorder, lotes, insertados } = armar();
      await tic(recorder, [fila('A', 'ok')]);
      await tic(recorder, [
        fila('A', 'ok', { actividad: true, counters: { proposals: 1 } }),
        fila('B', 'ok', { recuperada: true }),
        fila('C', 'ok'),
      ]);
      expect(insertados).toHaveLength(1);
      expect(lotes[1]).toMatchObject({ runId: null, historial: [] });
      expect(lotes[1].estado.map((f) => f.distributorId)).toEqual(['A', 'B']);
    });
  });
});
