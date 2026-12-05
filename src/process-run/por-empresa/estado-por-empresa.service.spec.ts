import type { DataSource } from 'typeorm';
import { ProcessName } from '../domain/process-catalog';
import type { FilaPorEmpresa } from '../process-run.context';
import {
  EstadoPorEmpresaService,
  unaPorEmpresa,
} from './estado-por-empresa.service';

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

function armar(opciones: { falla?: boolean; cuelga?: boolean } = {}) {
  const consultas: Array<{ sql: string; valores: unknown[] }> = [];
  const manager = {
    query: jest.fn((sql: string, valores: unknown[] = []) => {
      consultas.push({ sql, valores });
      return Promise.resolve([]);
    }),
  };
  let soltar: () => void = () => undefined;
  const dataSource = {
    transaction: jest.fn(async (fn: (m: typeof manager) => Promise<void>) => {
      if (opciones.falla) throw new Error('base caída');
      if (opciones.cuelga) await new Promise<void>((r) => (soltar = r));
      await fn(manager);
    }),
    query: jest.fn().mockResolvedValue([]),
  };
  const service = new EstadoPorEmpresaService(
    dataSource as unknown as DataSource,
  );
  return { service, consultas, dataSource, soltar: () => soltar() };
}

describe('unaPorEmpresa', () => {
  it('de dos anotaciones de la misma empresa queda la falla; si no, la última', () => {
    expect(
      unaPorEmpresa([
        fila('A', 'failed'),
        fila('A', 'ok'),
        fila('B', 'ok'),
        fila('B', 'partial'),
      ]).map((f) => [f.distributorId, f.estado]),
    ).toEqual([
      ['A', 'failed'],
      ['B', 'partial'],
    ]);
  });
});

describe('EstadoPorEmpresaService (DISENO-OBSERVABILIDAD §4.1, riesgos R1 y R2)', () => {
  const lote = (filas: FilaPorEmpresa[], runId: string | null = 'run-1') => ({
    proceso: ProcessName.REPURCHASE_ANTICIPATE,
    runId,
    historial: runId ? filas : [],
    estado: filas,
  });

  it('guarda el historial y el estado en una transacción con plazo', async () => {
    const { service, consultas } = armar();
    service.publicar(
      lote([
        fila('A', 'failed', {
          error: 'sin conexión',
          circuitOpenUntil: new Date('2026-12-02T12:01:00Z'),
        }),
        fila('B', 'ok', { counters: { invited: 2 }, actividad: true }),
      ]),
    );
    await service.alDia();
    expect(consultas[0].sql).toBe(
      `SET LOCAL statement_timeout = ${EstadoPorEmpresaService.PLAZO_MS}`,
    );
    const historial = consultas[1];
    expect(historial.sql).toContain('INSERT INTO "process_run_company"');
    expect(historial.sql).toContain(
      'ON CONFLICT ("run_id", "distributor_id") DO NOTHING',
    );
    expect(historial.valores).toEqual([
      'run-1',
      'A',
      ProcessName.REPURCHASE_ANTICIPATE,
      new Date('2026-12-02T12:00:00Z'),
      5,
      'failed',
      '{}',
      'sin conexión',
      expect.stringMatching(/^[0-9a-f]{16}$/),
      'run-1',
      'B',
      ProcessName.REPURCHASE_ANTICIPATE,
      new Date('2026-12-02T12:00:00Z'),
      5,
      'ok',
      '{"invited":2}',
      null,
      null,
    ]);
    const estado = consultas[2];
    expect(estado.sql).toContain('INSERT INTO "process_company_state" AS s');
    expect(estado.sql).toContain(
      `WHEN EXCLUDED."last_status" IN ('failed', 'timeout') THEN s."consecutive_failures" + 1`,
    );
    // Un tic en que no corrió no pisa el resultado de la última corrida.
    expect(estado.sql).toContain(
      `WHEN EXCLUDED."last_status" IN ('locked', 'paused', 'circuit_open') THEN s."last_status"`,
    );
    expect(estado.valores).toEqual([
      // A: falla → cuenta una falla y refleja el cortacircuito.
      ProcessName.REPURCHASE_ANTICIPATE,
      'A',
      'failed',
      new Date('2026-12-02T12:00:00Z'),
      null,
      new Date('2026-12-02T12:00:00Z'),
      'sin conexión',
      1,
      new Date('2026-12-02T12:01:00Z'),
      null,
      null,
      // B: bien y con trabajo → última actividad con sus contadores.
      ProcessName.REPURCHASE_ANTICIPATE,
      'B',
      'ok',
      new Date('2026-12-02T12:00:00Z'),
      new Date('2026-12-02T12:00:00Z'),
      null,
      null,
      0,
      null,
      new Date('2026-12-02T12:00:00Z'),
      '{"invited":2}',
    ]);
  });

  it('una corrida más vieja que la guardada no hace retroceder el estado', async () => {
    const { service, consultas } = armar();
    service.publicar(lote([fila('A', 'failed', { error: 'tarde' })]));
    await service.alDia();
    const estado = consultas.find((c) =>
      c.sql.includes('INSERT INTO "process_company_state"'),
    );
    expect(estado?.sql).toMatch(
      /DO UPDATE SET[\s\S]*WHERE EXCLUDED\."last_run_at" >= s\."last_run_at"\s*$/,
    );
  });

  it('sin corrida registrada sólo actualiza el estado', async () => {
    const { service, consultas } = armar();
    service.publicar(lote([fila('A', 'ok', { actividad: true })], null));
    await service.alDia();
    expect(consultas.map((c) => c.sql.trim().slice(0, 40))).toEqual([
      expect.stringContaining('SET LOCAL'),
      expect.stringContaining('INSERT INTO "process_company_state"'),
    ]);
  });

  it('un lote vacío no hace nada', async () => {
    const { service, dataSource } = armar();
    service.publicar(lote([]));
    await service.alDia();
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('R2: publicar no espera a la base (vuelve antes de que se escriba)', async () => {
    const { service, dataSource, soltar } = armar({ cuelga: true });
    service.publicar(lote([fila('A', 'ok')]));
    // Vuelve en el acto: la escritura ni siquiera empezó.
    expect(dataSource.transaction).not.toHaveBeenCalled();
    await new Promise((r) => setImmediate(r));
    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    soltar();
    await service.alDia();
  });

  it('R2: si la base falla, no lanza: queda un aviso en el log y sigue con el lote siguiente', async () => {
    const { service, dataSource } = armar({ falla: true });
    expect(() => {
      service.publicar(lote([fila('A', 'ok')]));
      service.publicar(lote([fila('B', 'ok')]));
    }).not.toThrow();
    await expect(service.alDia()).resolves.toBeUndefined();
    expect(dataSource.transaction).toHaveBeenCalledTimes(2);
  });

  it('R1: la cola está acotada; llena, descarta lo más viejo', async () => {
    const { service, dataSource } = armar();
    for (let i = 0; i < EstadoPorEmpresaService.COLA_MAXIMA + 25; i++) {
      service.publicar(lote([fila(`E${i}`, 'ok')]));
    }
    await service.alDia();
    expect(dataSource.transaction).toHaveBeenCalledTimes(
      EstadoPorEmpresaService.COLA_MAXIMA,
    );
  });

  it('cerrar el cortacircuito a mano limpia el espejo', async () => {
    const { service, dataSource } = armar();
    await service.cerrarCircuito(ProcessName.REPURCHASE_ANTICIPATE, 'A');
    expect(dataSource.query).toHaveBeenCalledWith(
      expect.stringContaining('"circuit_open_until" = NULL'),
      [ProcessName.REPURCHASE_ANTICIPATE, 'A'],
    );
  });
});
