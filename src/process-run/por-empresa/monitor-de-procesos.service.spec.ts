import type { DataSource } from 'typeorm';
import type { PausasDeProcesos } from '../control/pausas-de-procesos';
import {
  ProcessHealth,
  ProcessName,
  RunTrigger,
} from '../domain/process-catalog';
import { proximaEsperada } from '../domain/process-health';
import { ProcessCompanyStatus } from './entities/process-run-company.entity';
import type { ProcessRunService } from '../process-run.service';
import {
  MonitorDeProcesos,
  sloDe,
  ultimosDias,
} from './monitor-de-procesos.service';

const AHORA = new Date('2026-12-02T15:00:00Z');
const DIA = 24 * 3600_000;
const HACE_7 = new Date(AHORA.getTime() - 7 * DIA);

function armar(respuestas: Record<string, unknown[]> = {}) {
  const consultas: Array<{ marca: string; valores: unknown[] }> = [];
  const query = jest.fn((sql: string, valores: unknown[] = []) => {
    const marca = /\/\* (plataforma:[\w-]+) \*\//.exec(sql)?.[1] ?? 'corrida';
    consultas.push({ marca, valores });
    return Promise.resolve(respuestas[marca] ?? []);
  });
  const corridas = {
    estados: jest.fn().mockResolvedValue([]),
    listar: jest.fn().mockResolvedValue({ items: [], total: 0 }),
  };
  const pausas = {
    vigentes: jest.fn().mockResolvedValue([]),
    delProceso: jest.fn().mockResolvedValue(null),
  };
  const monitor = new MonitorDeProcesos(
    { query } as unknown as DataSource,
    corridas as unknown as ProcessRunService,
    pausas as unknown as PausasDeProcesos,
  );
  return { monitor, consultas, corridas, pausas, query };
}

describe('sloDe (DISENO-OBSERVABILIDAD §8.1)', () => {
  // Recompra: una corrida por hora.
  const proceso = ProcessName.REPURCHASE_ANTICIPATE;
  const medida = (extra: object) => ({
    ok: 168,
    failed: 0,
    missed: 0,
    first: HACE_7,
    last: AHORA,
    ...extra,
  });

  it('sin corridas en la ventana no hay medida', () => {
    expect(sloDe(undefined, proceso, HACE_7, AHORA)).toEqual({
      success: null,
      punctuality: null,
      budgetLeft: null,
    });
  });

  it('todo bien: éxito 1, puntualidad 1 y el margen de fallas entero', () => {
    expect(sloDe(medida({}), proceso, HACE_7, AHORA)).toEqual({
      success: 1,
      punctuality: 1,
      budgetLeft: 1,
    });
  });

  it('éxito = terminadas bien sobre terminadas; las salteadas no cuentan', () => {
    const r = sloDe(medida({ ok: 150, failed: 50 }), proceso, HACE_7, AHORA);
    expect(r.success).toBe(0.75);
    // 50 fallas contra 2 permitidas (1 % de 200): margen agotado.
    expect(r.budgetLeft).toBe(0);
  });

  it('margen de fallas: lo que queda del 1 % permitido', () => {
    const r = sloDe(medida({ ok: 999, failed: 1 }), proceso, HACE_7, AHORA);
    // 1 falla de 10 permitidas.
    expect(r.budgetLeft).toBe(0.9);
  });

  it('puntualidad: las ventanas sin corrida (huecos y la cola hasta ahora) bajan', () => {
    // 168 ventanas esperadas, 42 perdidas en huecos.
    expect(
      sloDe(medida({ missed: 42 }), proceso, HACE_7, AHORA).punctuality,
    ).toBe(0.75);
    // La última corrida fue hace 22 h: 21 ventanas perdidas en la cola.
    expect(
      sloDe(
        medida({ last: new Date(AHORA.getTime() - 22 * 3600_000) }),
        proceso,
        HACE_7,
        AHORA,
      ).punctuality,
    ).toBe(0.875);
  });

  it('un proceso que empezó a registrarse hace poco se mide desde su primera corrida', () => {
    const r = sloDe(
      medida({ ok: 24, first: new Date(AHORA.getTime() - DIA) }),
      proceso,
      HACE_7,
      AHORA,
    );
    expect(r.punctuality).toBe(1);
  });

  it('sólo salteadas: sin éxito ni margen que informar', () => {
    const r = sloDe(medida({ ok: 0 }), proceso, HACE_7, AHORA);
    expect(r).toMatchObject({ success: null, budgetLeft: null });
  });
});

describe('ultimosDias', () => {
  it('los días argentinos del más viejo a hoy', () => {
    // 02:00 UTC del 3 todavía es el 2 en Argentina.
    expect(ultimosDias(new Date('2026-12-03T02:00:00Z'), 3)).toEqual([
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
    ]);
  });
});

describe('MonitorDeProcesos', () => {
  it('medidas: una consulta para todos los procesos, sin corridas por empresa ni webhooks', async () => {
    const { monitor, query } = armar({
      'plataforma:procesos-slo': [
        {
          process: ProcessName.FLEET_ALERTS,
          ok: '7',
          failed: '1',
          missed: '2',
          first: '2026-11-26T00:00:00Z',
          last: '2026-12-02T00:00:00Z',
        },
      ],
    });
    const medidas = await monitor.medidas(HACE_7);
    expect(query).toHaveBeenCalledTimes(1);
    const sql = (query.mock.calls[0] as [string])[0];
    expect(sql).toContain('r."distributor_id" IS NULL');
    expect(sql).toContain(`r."trigger_source" <> 'webhook'`);
    expect(medidas.get(ProcessName.FLEET_ALERTS)).toEqual({
      ok: 7,
      failed: 1,
      missed: 2,
      first: new Date('2026-11-26T00:00:00Z'),
      last: new Date('2026-12-02T00:00:00Z'),
    });
  });

  it('control: pausas del proceso entero, empresas en pausa y cortacircuitos abiertos por proceso', async () => {
    const { monitor, pausas } = armar({
      'plataforma:procesos-circuitos': [
        { process: ProcessName.CYLINDER_RECOVERY, n: '2' },
      ],
    });
    pausas.vigentes.mockResolvedValue([
      { process: ProcessName.FLEET_ALERTS, distributorId: null },
      { process: ProcessName.REPURCHASE_ANTICIPATE, distributorId: 'A' },
      { process: ProcessName.REPURCHASE_ANTICIPATE, distributorId: 'B' },
    ]);
    const control = await monitor.control(AHORA);
    expect([...control.pausados]).toEqual([ProcessName.FLEET_ALERTS]);
    expect(control.empresasEnPausa.get(ProcessName.REPURCHASE_ANTICIPATE)).toBe(
      2,
    );
    expect(control.circuitosAbiertos.get(ProcessName.CYLINDER_RECOVERY)).toBe(
      2,
    );
  });

  it('tendencia: un punto por día, con los días sin corridas en cero y las parciales como buenas', () => {
    const porDia = new Map([
      [
        '2026-12-01',
        {
          process: ProcessName.FLEET_ALERTS,
          day: '2026-12-01',
          runs: 4,
          ok: 2,
          partial: 1,
          failed: 1,
          skipped: 0,
          p95: 10,
          max: 12,
        },
      ],
    ]);
    expect(
      MonitorDeProcesos.tendencia(['2026-11-30', '2026-12-01'], porDia),
    ).toEqual([
      { day: '2026-11-30', ok: 0, failed: 0 },
      { day: '2026-12-01', ok: 3, failed: 1 },
    ]);
  });

  describe('ficha de un proceso', () => {
    it('arma catálogo, salud, pausa, SLO, la serie de 30 días completa y las últimas corridas', async () => {
      const { monitor, corridas, pausas } = armar({
        'plataforma:procesos-slo': [
          {
            process: ProcessName.REPURCHASE_ANTICIPATE,
            ok: 168,
            failed: 0,
            missed: 0,
            first: HACE_7,
            last: AHORA,
          },
        ],
        'plataforma:procesos-por-dia': [
          {
            process: ProcessName.REPURCHASE_ANTICIPATE,
            day: '2026-12-02',
            runs: 12,
            ok: 10,
            partial: 1,
            failed: 0,
            skipped: 1,
            p95: '120.6',
            max: 300,
          },
        ],
      });
      const ultima = new Date('2026-12-02T14:00:00Z');
      corridas.estados.mockResolvedValue([
        {
          proceso: ProcessName.REPURCHASE_ANTICIPATE,
          distributorId: null,
          salud: ProcessHealth.OK,
          ultima: { startedAt: ultima },
          ultimaBuena: ultima,
        },
      ]);
      corridas.listar.mockResolvedValue({
        items: [
          { id: 'r2', trigger: RunTrigger.MANUAL, startedAt: AHORA },
          { id: 'r1', trigger: RunTrigger.CRON, startedAt: ultima },
        ],
        total: 2,
      });
      pausas.delProceso.mockResolvedValue({
        reason: 'Mantenimiento programado',
        publicMessage: null,
        until: null,
        updatedBy: 'super-1',
        updatedAt: AHORA,
      });
      const ficha = await monitor.ficha(
        ProcessName.REPURCHASE_ANTICIPATE,
        AHORA,
      );
      expect(ficha).toMatchObject({
        process: ProcessName.REPURCHASE_ANTICIPATE,
        moduleKey: 'repurchase',
        manualRun: 'empresa',
        pausable: true,
        perCompany: true,
        health: ProcessHealth.OK,
        lastRunAt: ultima,
        lastOkAt: ultima,
        control: {
          paused: true,
          distributorId: null,
          reason: 'Mantenimiento programado',
        },
        pausedCompanies: 0,
        openCircuits: 0,
        slo: {
          success7d: 1,
          punctuality7d: 1,
          target: { success: 0.99, punctuality: 0.98 },
          budgetLeft: 1,
        },
        lastRuns: [{ id: 'r2' }, { id: 'r1' }],
      });
      // La manual no corre el horario: la próxima sale de la última del cron.
      expect(ficha.nextExpectedAt).toEqual(
        proximaEsperada(ultima, ProcessName.REPURCHASE_ANTICIPATE),
      );
      expect(ficha.series30d).toHaveLength(30);
      expect(ficha.series30d.at(-1)).toEqual({
        day: '2026-12-02',
        runs: 12,
        ok: 10,
        partial: 1,
        failed: 0,
        skipped: 1,
        p95Ms: 121,
        maxMs: 300,
      });
      expect(ficha.series30d[0]).toMatchObject({ runs: 0, p95Ms: null });
      expect(corridas.listar).toHaveBeenCalledWith({
        process: ProcessName.REPURCHASE_ANTICIPATE,
        limit: 20,
        offset: 0,
      });
    });

    it('un proceso que nunca corrió: never, sin fechas ni pausa', async () => {
      const { monitor } = armar();
      expect(
        await monitor.ficha(ProcessName.PROCESS_RUN_PURGE, AHORA),
      ).toMatchObject({
        health: ProcessHealth.NEVER,
        lastRunAt: null,
        nextExpectedAt: null,
        control: null,
        moduleKey: null,
        manualRun: 'no',
        pausable: false,
        perCompany: false,
        slo: { success7d: null, budgetLeft: null },
      });
    });

    it('sin N+1: la cantidad de consultas no depende de cuántas empresas haya', async () => {
      const { monitor, consultas } = armar();
      await monitor.ficha(ProcessName.REPURCHASE_ANTICIPATE, AHORA);
      expect(consultas.map((c) => c.marca).sort()).toEqual([
        'plataforma:procesos-circuitos',
        'plataforma:procesos-por-dia',
        'plataforma:procesos-slo',
        'plataforma:procesos-slo',
      ]);
    });
  });

  describe('el proceso en cada empresa', () => {
    const fila = (extra: object) => ({
      distributor_id: 'A',
      name: 'Empresa A',
      company_status: 'active',
      module_enabled: true,
      switch_raw: null,
      state: 'never',
      last_status: null,
      last_run_at: null,
      last_ok_at: null,
      last_failure_at: null,
      last_error: null,
      consecutive_failures: null,
      circuit_open_until: null,
      pause_reason: null,
      pause_message: null,
      pause_until: null,
      total: '2',
      ...extra,
    });

    it('una sola consulta, cualquiera sea la cantidad de empresas, con el filtro y la paginación', async () => {
      const { monitor, consultas } = armar({
        'plataforma:proceso-empresas': [
          fila({
            state: 'circuit_open',
            last_status: 'failed',
            last_run_at: '2026-12-02T14:00:00Z',
            last_failure_at: '2026-12-02T14:00:00Z',
            last_error: 'sin conexión',
            consecutive_failures: 3,
            circuit_open_until: '2026-12-02T15:01:00Z',
            switch_raw: '1',
          }),
          fila({
            distributor_id: 'B',
            name: 'Empresa B',
            state: 'paused',
            pause_reason: 'Deuda con el proveedor',
            pause_message: 'Volvemos pronto',
            pause_until: '2026-12-03T00:00:00Z',
            switch_raw: '0',
          }),
        ],
      });
      const r = await monitor.empresas(
        ProcessName.REPURCHASE_ANTICIPATE,
        {
          status: ProcessCompanyStatus.CIRCUIT_OPEN,
          limit: 10,
          offset: 20,
        },
        AHORA,
      );
      expect(consultas).toHaveLength(1);
      expect(consultas[0].valores).toEqual([
        ProcessName.REPURCHASE_ANTICIPATE,
        'repurchase',
        expect.any(Boolean),
        'repurchase',
        AHORA,
        'circuit_open',
        10,
        20,
      ]);
      expect(r.total).toBe(2);
      expect(r.items[0]).toEqual({
        distributorId: 'A',
        name: 'Empresa A',
        companyStatus: 'active',
        moduleEnabled: true,
        moduleOn: true,
        state: 'circuit_open',
        lastStatus: 'failed',
        lastRunAt: new Date('2026-12-02T14:00:00Z'),
        lastOkAt: null,
        lastFailureAt: new Date('2026-12-02T14:00:00Z'),
        lastError: 'sin conexión',
        consecutiveFailures: 3,
        circuitOpenUntil: new Date('2026-12-02T15:01:00Z'),
        pause: null,
      });
      expect(r.items[1]).toMatchObject({
        state: 'paused',
        moduleOn: false,
        consecutiveFailures: 0,
        pause: {
          reason: 'Deuda con el proveedor',
          publicMessage: 'Volvemos pronto',
          until: new Date('2026-12-03T00:00:00Z'),
        },
      });
    });

    it('un proceso sin módulo no informa módulo ni interruptor; sin filas, total 0', async () => {
      const { monitor, consultas } = armar({
        'plataforma:proceso-empresas': [],
      });
      const r = await monitor.empresas(
        ProcessName.DRIVER_CASH_ALERT,
        { limit: 50, offset: 0 },
        AHORA,
      );
      expect(r).toMatchObject({ items: [], total: 0 });
      expect(consultas[0].valores.slice(1, 4)).toEqual([null, false, null]);
      expect(consultas[0].valores[5]).toBeNull();
    });
  });

  describe('las empresas de una corrida', () => {
    it('404 PROCESS_RUN_NOT_FOUND si la corrida no existe (no consulta las filas)', async () => {
      const { monitor, query } = armar();
      await expect(monitor.empresasDeLaCorrida('run-x')).rejects.toMatchObject({
        status: 404,
        response: { code: 'PROCESS_RUN_NOT_FOUND' },
      });
      expect(query).toHaveBeenCalledTimes(1);
    });

    it('devuelve el estado de la corrida y una fila por empresa', async () => {
      const { monitor, consultas } = armar({
        corrida: [{ status: 'partial' }],
        'plataforma:corrida-empresas': [
          {
            distributor_id: 'A',
            name: 'Empresa A',
            status: 'failed',
            started_at: '2026-12-02T14:00:00Z',
            duration_ms: 40,
            counters: {},
            error: 'sin conexión',
            error_fingerprint: '0123456789abcdef',
          },
        ],
      });
      const r = await monitor.empresasDeLaCorrida(
        'run-1',
        ProcessCompanyStatus.FAILED,
      );
      expect(r).toEqual({
        runId: 'run-1',
        status: 'partial',
        items: [
          {
            distributorId: 'A',
            name: 'Empresa A',
            status: 'failed',
            startedAt: new Date('2026-12-02T14:00:00Z'),
            durationMs: 40,
            counters: {},
            error: 'sin conexión',
            errorFingerprint: '0123456789abcdef',
          },
        ],
      });
      expect(consultas[1].valores).toEqual(['run-1', 'failed']);
    });
  });
});
