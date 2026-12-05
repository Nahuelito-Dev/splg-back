import type { DataSource } from 'typeorm';
import type { ProcessConfigService } from '../../distributor/process-config.service';
import type {
  PausasDeProcesos,
  PausaVigente,
} from '../../process-run/control/pausas-de-procesos';
import { ProcessName } from '../../process-run/domain/process-catalog';
import {
  EstadoDeLosModulos,
  procesosDelModulo,
} from './estado-de-los-modulos.service';

// 12:00 de Argentina.
const AHORA = new Date('2026-12-02T15:00:00Z');
const A = 'empresa-a';
const B = 'empresa-b';

const pausa = (
  process: ProcessName,
  distributorId: string | null,
  publicMessage: string | null = null,
): PausaVigente => ({
  controlId: 'c1',
  process,
  distributorId,
  reason: 'MOTIVO INTERNO: el proveedor nos cortó',
  publicMessage,
  until: null,
  updatedBy: 'super-1',
  updatedAt: AHORA,
});

const fila = (process: ProcessName, extra: Record<string, unknown> = {}) => ({
  process,
  last_status: 'ok',
  last_run_at: new Date('2026-12-02T11:00:00Z'),
  last_ok_at: new Date('2026-12-02T11:00:00Z'),
  circuit_open_until: null,
  last_activity_at: null,
  last_activity_counters: null,
  ...extra,
});

function armar(
  filas: Array<ReturnType<typeof fila>> = [],
  pausas: PausaVigente[] = [],
  horas: Record<string, number> = { runHour: 9, cronHour: 6 },
) {
  const query = jest.fn().mockResolvedValue(filas);
  const servicio = new EstadoDeLosModulos(
    { query } as unknown as DataSource,
    {
      vigentes: () => Promise.resolve(pausas),
    } as unknown as PausasDeProcesos,
    {
      obtener: () => Promise.resolve(horas),
    } as unknown as ProcessConfigService,
  );
  return { servicio, query };
}

const RECOMPRA = {
  key: 'repurchase' as const,
  enabled: true,
  companySwitch: true,
};

describe('EstadoDeLosModulos (DISENO-OBSERVABILIDAD §7.2 y §7.8)', () => {
  it('lee sólo lo de la empresa pedida: su estado y las pausas que la alcanzan', async () => {
    const { servicio, query } = armar(
      [],
      [
        pausa(ProcessName.REPURCHASE_ANTICIPATE, A),
        pausa(ProcessName.CYLINDER_RECOVERY, B),
        pausa(ProcessName.FLEET_PLANNER_DAILY, null),
      ],
    );
    const lectura = await servicio.leer(A, AHORA);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('WHERE "distributor_id" = $1'),
      [A],
    );
    expect(lectura.pausas.map((p) => [p.process, p.distributorId])).toEqual([
      [ProcessName.REPURCHASE_ANTICIPATE, A],
      [ProcessName.FLEET_PLANNER_DAILY, null],
    ]);
  });

  describe('lo que ve la empresa', () => {
    it('fuera del plan: not_in_plan; apagado por la empresa: off', async () => {
      const { servicio } = armar();
      const lectura = await servicio.leer(A, AHORA);
      expect(
        await servicio.estado(lectura, { ...RECOMPRA, enabled: false }),
      ).toEqual({
        state: 'not_in_plan',
        lastActivity: null,
        nextAt: null,
        message: null,
      });
      expect(
        (await servicio.estado(lectura, { ...RECOMPRA, companySwitch: false }))
          .state,
      ).toBe('off');
    });

    it('funcionando: última actividad resumida y próxima corrida (hoy ya corrió: mañana a su hora)', async () => {
      const { servicio } = armar([
        fila(ProcessName.REPURCHASE_ANTICIPATE, {
          last_activity_at: new Date('2026-12-02T12:00:05Z'),
          last_activity_counters: { invited: 12 },
        }),
      ]);
      const lectura = await servicio.leer(A, AHORA);
      expect(await servicio.estado(lectura, RECOMPRA)).toEqual({
        state: 'working',
        lastActivity: {
          at: '2026-12-02T12:00:05.000Z',
          summary: '12 invitaciones enviadas',
        },
        nextAt: '2026-12-03T12:00:00.000Z',
        message: null,
      });
    });

    it('próxima corrida: hoy si todavía no llegó la hora y hoy no corrió', async () => {
      const { servicio } = armar([], [], { runHour: 18 });
      const lectura = await servicio.leer(A, AHORA);
      expect((await servicio.estado(lectura, RECOMPRA)).nextAt).toBe(
        '2026-12-02T21:00:00.000Z',
      );
    });

    it.each([24, -1, 9.5])(
      'próxima corrida: con una hora configurada inválida (%p) no promete nada',
      async (hora) => {
        const { servicio } = armar([], [], { runHour: hora });
        const lectura = await servicio.leer(A, AHORA);
        expect((await servicio.estado(lectura, RECOMPRA)).nextAt).toBeNull();
      },
    );

    it('un módulo que no es diario no promete próxima corrida; sin proceso principal, funcionando a secas', async () => {
      const { servicio } = armar();
      const lectura = await servicio.leer(A, AHORA);
      expect(
        await servicio.estado(lectura, {
          key: 'route_batching',
          enabled: true,
          companySwitch: true,
        }),
      ).toEqual({
        state: 'working',
        lastActivity: null,
        nextAt: null,
        message: null,
      });
      expect(
        (
          await servicio.estado(lectura, {
            key: 'chat',
            enabled: true,
            companySwitch: null,
          })
        ).state,
      ).toBe('working');
    });

    it.each([
      ['de la empresa', A],
      ['del proceso entero', null],
    ])(
      'pausa %s: paused con el mensaje público y sin próxima corrida',
      async (_n, de) => {
        const { servicio } = armar(
          [],
          [pausa(ProcessName.REPURCHASE_ANTICIPATE, de, 'Volvemos mañana')],
        );
        const lectura = await servicio.leer(A, AHORA);
        expect(await servicio.estado(lectura, RECOMPRA)).toEqual({
          state: 'paused',
          lastActivity: null,
          nextAt: null,
          message: 'Volvemos mañana',
        });
      },
    );

    it('otra distribuidora: la pausa de B no cambia lo que ve A', async () => {
      const { servicio } = armar(
        [],
        [pausa(ProcessName.REPURCHASE_ANTICIPATE, B, 'Sólo para B')],
      );
      const estado = await servicio.estado(
        await servicio.leer(A, AHORA),
        RECOMPRA,
      );
      expect(estado).toMatchObject({ state: 'working', message: null });
    });

    it('nunca lleva errores, ids, instancias ni el motivo interno, aunque el proceso falle o esté en pausa', async () => {
      const { servicio } = armar(
        [
          fila(ProcessName.REPURCHASE_ANTICIPATE, {
            last_status: 'failed',
            last_error: 'ECONNREFUSED 10.0.0.5:5432',
            circuit_open_until: new Date(AHORA.getTime() + 60_000),
            run_id: 'run-secreto',
            trace_id: 'traza-secreta',
            instance: 'host:123',
          }),
        ],
        [
          pausa(
            ProcessName.REPURCHASE_ANTICIPATE,
            A,
            'Estamos en mantenimiento',
          ),
        ],
      );
      const estado = await servicio.estado(
        await servicio.leer(A, AHORA),
        RECOMPRA,
      );
      const texto = JSON.stringify(estado);
      expect(texto).not.toMatch(
        /error|traceId|runId|instance|reason|MOTIVO|ECONNREFUSED|secret|repurchase_anticipate|host:123/i,
      );
      expect(Object.keys(estado).sort()).toEqual([
        'lastActivity',
        'message',
        'nextAt',
        'state',
      ]);
    });

    it('una falla técnica no se le muestra a la empresa como falla: sigue working', async () => {
      const { servicio } = armar([
        fila(ProcessName.REPURCHASE_ANTICIPATE, { last_status: 'failed' }),
      ]);
      const estado = await servicio.estado(
        await servicio.leer(A, AHORA),
        RECOMPRA,
      );
      expect(estado.state).toBe('working');
    });
  });

  describe('lo que ve la plataforma', () => {
    it('la salud del módulo es la peor de sus procesos por empresa', async () => {
      const { servicio } = armar(
        [
          fila(ProcessName.DOCUMENT_READING),
          fila(ProcessName.DOCUMENT_READING_PROPOSALS, {
            last_status: 'failed',
            last_run_at: new Date('2026-12-02T14:00:00Z'),
            last_ok_at: null,
          }),
        ],
        [],
      );
      const lectura = await servicio.leer(A, AHORA);
      expect(servicio.operacion(lectura, 'document_reading')).toEqual({
        health: 'failed',
        lastRunAt: '2026-12-02T14:00:00.000Z',
        lastOkAt: '2026-12-02T11:00:00.000Z',
        processes: [
          { process: ProcessName.DOCUMENT_READING, health: 'ok' },
          { process: ProcessName.DOCUMENT_READING_PROPOSALS, health: 'failed' },
        ],
      });
    });

    it.each([
      [
        'circuit_open',
        [
          fila(ProcessName.REPURCHASE_ANTICIPATE, {
            last_status: 'failed',
            circuit_open_until: new Date(AHORA.getTime() + 60_000),
          }),
        ],
        [],
      ],
      [
        'ok',
        [
          fila(ProcessName.REPURCHASE_ANTICIPATE, {
            circuit_open_until: new Date(AHORA.getTime() - 1),
          }),
        ],
        [],
      ],
      [
        'partial',
        [fila(ProcessName.REPURCHASE_ANTICIPATE, { last_status: 'partial' })],
        [],
      ],
      [
        'failed',
        [fila(ProcessName.REPURCHASE_ANTICIPATE, { last_status: 'timeout' })],
        [],
      ],
      [
        'paused',
        [fila(ProcessName.REPURCHASE_ANTICIPATE)],
        [pausa(ProcessName.REPURCHASE_ANTICIPATE, null)],
      ],
      [
        'failed',
        [
          fila(ProcessName.REPURCHASE_ANTICIPATE, {
            last_status: 'failed',
            circuit_open_until: new Date(AHORA.getTime() - 1),
          }),
        ],
        [],
      ],
      [
        'never',
        [fila(ProcessName.REPURCHASE_ANTICIPATE, { last_status: 'paused' })],
        [],
      ],
      ['never', [], []],
    ])('recompra %s', async (salud, filas, pausas) => {
      const { servicio } = armar(filas, pausas);
      expect(
        servicio.operacion(await servicio.leer(A, AHORA), 'repurchase')?.health,
      ).toBe(salud);
    });

    it('un módulo sin procesos por empresa no tiene operación', async () => {
      const { servicio } = armar();
      expect(procesosDelModulo('chat')).toEqual([]);
      expect(
        servicio.operacion(await servicio.leer(A, AHORA), 'chat'),
      ).toBeNull();
    });
  });
});
