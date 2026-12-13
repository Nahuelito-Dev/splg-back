import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Repository } from 'typeorm';
import { DistributorService } from '../distributor/distributor.service';
import { DistributorStatus } from '../distributor/entities/distributor.entity';
import {
  EVENTO_NOTIFICAR_ADMIN,
  NotificarAdminEvent,
} from '../common/events/notificar-admin.event';
import { ProcessHealth, ProcessName } from './domain/process-catalog';
import { ProcessRun } from './entities/process-run.entity';
import { ProcessRunService } from './process-run.service';
import type { PausasDeProcesos } from './control/pausas-de-procesos';
import type { RedisService } from '../redis/redis.service';
import { ProcessRunWatchCron } from './process-run-watch.cron';

const AHORA = new Date('2026-11-03T15:00:00Z'); // 12:00 en Argentina
// El monitoreo lleva dos días corriendo.
const DESDE = new Date('2026-11-01T15:00:00Z');

function armar(
  estados: Array<{
    proceso: ProcessName;
    distributorId: string | null;
    salud: ProcessHealth;
    error?: string;
  }>,
  pausas: Array<{ process: ProcessName; distributorId: string | null }> = [],
) {
  const qb = {
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue({ affected: 2 }),
    select: jest.fn().mockReturnThis(),
    getRawOne: jest.fn().mockResolvedValue({ desde: DESDE }),
  };
  const repo = {
    createQueryBuilder: jest.fn().mockReturnValue(qb),
    query: jest.fn().mockResolvedValue([[], 5]),
  };
  const service = {
    avisosGuardados: jest.fn((claves: string[]) =>
      Promise.resolve(new Set(claves.filter((c) => bandeja.has(c)))),
    ),
    cortes: jest.fn().mockResolvedValue([]),
    estados: jest.fn().mockResolvedValue(
      estados.map((e) => ({
        ...e,
        ultima: e.error ? { error: e.error } : null,
        ultimaBuena: null,
      })),
    ),
  };
  const distributors = {
    findAll: jest.fn().mockResolvedValue([
      {
        distributorId: 'd1',
        name: 'Empresa 1',
        status: DistributorStatus.ACTIVE,
      },
      {
        distributorId: 'd2',
        name: 'Empresa 2',
        status: DistributorStatus.ACTIVE,
      },
      {
        distributorId: 'd3',
        name: 'Empresa 3',
        status: DistributorStatus.SUSPENDED,
      },
      {
        distributorId: 'd4',
        name: 'Empresa 4',
        status: DistributorStatus.ACTIVE,
      },
    ]),
  };
  // La bandeja: guarda cada aviso que se pide, por su clave.
  const bandeja = new Set<string>();
  const events = {
    emit: jest.fn((_nombre: string, e: NotificarAdminEvent) => {
      bandeja.add(e.dedupeKey);
      return true;
    }),
  };
  const memoria = new Map<string, string>();
  const redis = {
    get: jest.fn((k: string) => Promise.resolve(memoria.get(k) ?? null)),
    setex: jest.fn((k: string, _ttl: number, v: string) => {
      memoria.set(k, v);
      return Promise.resolve();
    }),
  };
  const config = { get: jest.fn((_k: string, d: number) => d) };
  const cron = new ProcessRunWatchCron(
    repo as unknown as Repository<ProcessRun>,
    service as unknown as ProcessRunService,
    distributors as unknown as DistributorService,
    events as unknown as EventEmitter2,
    config as unknown as ConfigService,
    {
      vigentes: () => Promise.resolve(pausas),
    } as unknown as PausasDeProcesos,
    redis as unknown as RedisService,
  );
  return { cron, repo, events, qb, service, redis, bandeja };
}

const eventoDe = (events: { emit: jest.Mock }) =>
  (events.emit.mock.calls[0] as [string, NotificarAdminEvent])[1];

const emitidos = (events: { emit: jest.Mock }) =>
  events.emit.mock.calls.map(([nombre, e]: [string, NotificarAdminEvent]) => [
    nombre,
    e.distributorId,
    e.dedupeKey,
  ]);

describe('ProcessRunWatchCron', () => {
  it('un proceso global con alerta avisa UNA vez a la bandeja de la plataforma, no a las empresas', async () => {
    const { cron, events } = armar([
      {
        proceso: ProcessName.REPURCHASE_ANTICIPATE,
        distributorId: null,
        salud: ProcessHealth.LATE,
        error: 'El proveedor no respondió',
      },
      {
        proceso: ProcessName.STOCK_LOW_ALERT,
        distributorId: null,
        salud: ProcessHealth.OK,
      },
    ]);
    const r = await cron.vigilar(AHORA);
    expect(r.alerts).toBe(1);
    expect(emitidos(events)).toEqual([
      [
        EVENTO_NOTIFICAR_ADMIN,
        null,
        'process-run:repurchase_anticipate:global:late:2026-11-03',
      ],
    ]);
    const evento = eventoDe(events);
    expect(evento.title).toBe(
      'Proceso automático: Recompra: invitaciones anticipadas',
    );
    expect(evento.body).toBe(
      '«Recompra: invitaciones anticipadas» no corrió a tiempo. Último error: El proveedor no respondió',
    );
    expect(evento.link).toEqual({
      entity: 'process-run',
      id: 'repurchase_anticipate',
    });
  });

  it('sanea el error antes de enviarlo en el aviso', async () => {
    const { cron, events } = armar([
      {
        proceso: ProcessName.REPURCHASE_ANTICIPATE,
        distributorId: null,
        salud: ProcessHealth.FAILED,
        error: 'Bearer secreto token=otro email persona@empresa.com',
      },
    ]);
    await cron.vigilar(AHORA);
    const body = eventoDe(events).body;
    expect(body).toContain('[oculto]');
    expect(body).not.toMatch(/secreto|otro|persona@empresa/);
  });

  it.each([
    [ProcessHealth.FAILED, 'terminó con error'],
    [ProcessHealth.STUCK, 'quedó trabado'],
  ])('un proceso global %s avisa «%s»', async (salud, texto) => {
    const { cron, events } = armar([
      { proceso: ProcessName.FLEET_ALERTS, distributorId: null, salud },
    ]);
    await cron.vigilar(AHORA);
    expect(eventoDe(events).body).toContain(texto);
  });

  it('un proceso que nunca corrió avisa sólo cuando el monitoreo lleva más de 1,5 períodos', async () => {
    // Diario: 1,5 períodos son 36 h; el monitoreo lleva 48 h.
    const diario = armar([
      {
        proceso: ProcessName.STOCK_LOW_ALERT,
        distributorId: null,
        salud: ProcessHealth.NEVER,
      },
    ]);
    await diario.cron.vigilar(AHORA);
    expect(eventoDe(diario.events).body).toContain('todavía no corrió');
    // Recién activado: no hay de qué avisar todavía.
    const nuevo = armar([
      {
        proceso: ProcessName.STOCK_LOW_ALERT,
        distributorId: null,
        salud: ProcessHealth.NEVER,
      },
    ]);
    nuevo.qb.getRawOne.mockResolvedValue({
      desde: new Date('2026-11-03T14:00:00Z'),
    });
    await nuevo.cron.vigilar(AHORA);
    expect(nuevo.events.emit).not.toHaveBeenCalled();
    // Sin ninguna corrida registrada tampoco.
    const vacio = armar([
      {
        proceso: ProcessName.STOCK_LOW_ALERT,
        distributorId: null,
        salud: ProcessHealth.NEVER,
      },
    ]);
    vacio.qb.getRawOne.mockResolvedValue({ desde: null });
    await vacio.cron.vigilar(AHORA);
    expect(vacio.events.emit).not.toHaveBeenCalled();
  });

  it('una corrida de una empresa se avisa a la plataforma, con el nombre de la empresa', async () => {
    const { cron, events } = armar([
      {
        proceso: ProcessName.CYLINDER_RECOVERY,
        distributorId: 'd2',
        salud: ProcessHealth.FAILED,
      },
    ]);
    await cron.vigilar(AHORA);
    expect(emitidos(events)).toEqual([
      [
        EVENTO_NOTIFICAR_ADMIN,
        null,
        'process-run:cylinder_recovery:d2:failed:2026-11-03',
      ],
    ]);
    expect(eventoDe(events).title).toBe(
      'Proceso automático: Recupero de envases de Empresa 2',
    );
  });

  it('una empresa activa se vigila; una suspendida o inexistente no', async () => {
    const { cron, events } = armar([
      {
        proceso: ProcessName.CYLINDER_RECOVERY,
        distributorId: 'd4',
        salud: ProcessHealth.FAILED,
      },
      {
        proceso: ProcessName.CYLINDER_RECOVERY,
        distributorId: 'd3',
        salud: ProcessHealth.FAILED,
      },
      {
        proceso: ProcessName.CYLINDER_RECOVERY,
        distributorId: 'd9',
        salud: ProcessHealth.FAILED,
      },
    ]);
    const r = await cron.vigilar(AHORA);
    expect(r.alerts).toBe(1);
    expect(emitidos(events)).toEqual([
      [
        EVENTO_NOTIFICAR_ADMIN,
        null,
        'process-run:cylinder_recovery:d4:failed:2026-11-03',
      ],
    ]);
  });

  it.each([ProcessHealth.OK, ProcessHealth.PARTIAL, ProcessHealth.RUNNING])(
    'el estado %s no avisa',
    async (salud) => {
      const { cron, events } = armar([
        { proceso: ProcessName.FLEET_ALERTS, distributorId: null, salud },
      ]);
      await cron.vigilar(AHORA);
      expect(events.emit).not.toHaveBeenCalled();
    },
  );

  it('en pausa no es atraso ni falla: no avisa del proceso pausado ni de la empresa pausada, y sí de lo demás', async () => {
    const { cron, events } = armar(
      [
        {
          proceso: ProcessName.REPURCHASE_ANTICIPATE,
          distributorId: null,
          salud: ProcessHealth.LATE,
        },
        {
          proceso: ProcessName.CYLINDER_RECOVERY,
          distributorId: 'd1',
          salud: ProcessHealth.FAILED,
        },
        {
          proceso: ProcessName.CYLINDER_RECOVERY,
          distributorId: 'd2',
          salud: ProcessHealth.FAILED,
        },
      ],
      [
        { process: ProcessName.REPURCHASE_ANTICIPATE, distributorId: null },
        { process: ProcessName.CYLINDER_RECOVERY, distributorId: 'd1' },
      ],
    );
    const r = await cron.vigilar(AHORA);
    expect(r.alerts).toBe(1);
    expect(emitidos(events).map(([, , clave]) => clave)).toEqual([
      expect.stringContaining('cylinder_recovery:d2'),
    ]);
  });

  it('no se avisa a sí misma', async () => {
    const { cron, events } = armar([
      {
        proceso: ProcessName.PROCESS_RUN_WATCH,
        distributorId: null,
        salud: ProcessHealth.LATE,
      },
    ]);
    await cron.vigilar(AHORA);
    expect(events.emit).not.toHaveBeenCalled();
  });

  describe('cortes del servidor y resumen (A4, A5)', () => {
    const procesosConFalla = (n: number) =>
      [
        ProcessName.FLEET_ALERTS,
        ProcessName.STOCK_LOW_ALERT,
        ProcessName.REPURCHASE_ANTICIPATE,
        ProcessName.DOCUMENT_READING,
        ProcessName.DRIVER_CASH_ALERT,
        ProcessName.IMPORT_CLEANUP,
        ProcessName.LEAD_REMINDER,
        ProcessName.FINANCE_RECONCILIATION,
        ProcessName.STOCK_RECONCILIATION,
        ProcessName.INSURANCE_ALERTS,
      ]
        .slice(0, n)
        .map((proceso) => ({
          proceso,
          distributorId: null,
          salud: ProcessHealth.FAILED,
        }));

    it('un corte avisa una sola vez como server_gap, con desde/hasta en hora argentina y la duración', async () => {
      const { cron, events, service } = armar([]);
      service.cortes.mockResolvedValue([
        {
          desde: new Date('2026-11-03T02:00:00Z'),
          hasta: new Date('2026-11-03T12:05:00Z'),
        },
      ]);
      const r = await cron.vigilar(AHORA);
      expect(r.gaps).toBe(1);
      const e = eventoDe(events);
      expect(e).toMatchObject({
        kind: 'server_gap',
        distributorId: null,
        title: 'El sistema estuvo sin correr procesos',
        dedupeKey: 'server-gap:2026-11-03T02:00:00.000Z',
        link: { entity: 'process-run', id: 'process_run_watch' },
      });
      expect(e.body).toContain('02/11/2026 23:00');
      expect(e.body).toContain('03/11/2026 09:05');
      expect(e.body).toContain('10 horas y 5 minutos');
      // La pasada siguiente ve el mismo corte: no se vuelve a pedir.
      events.emit.mockClear();
      await cron.vigilar(AHORA);
      expect(events.emit).not.toHaveBeenCalled();
    });

    it('un corte que terminó hace más de 24 horas no se avisa; en el borde, sí', async () => {
      const { cron, events, service } = armar([]);
      const corte = (hace: number) => ({
        desde: new Date(AHORA.getTime() - hace - 3600_000),
        hasta: new Date(AHORA.getTime() - hace),
      });
      service.cortes.mockResolvedValue([corte(24 * 3600_000 + 1)]);
      expect((await cron.vigilar(AHORA)).gaps).toBe(0);
      expect(events.emit).not.toHaveBeenCalled();
      service.cortes.mockResolvedValue([corte(24 * 3600_000)]);
      expect((await cron.vigilar(AHORA)).gaps).toBe(1);
    });

    it('menos de 4 avisos nuevos salen cada uno por su cuenta', async () => {
      const { cron, events } = armar(procesosConFalla(3));
      const r = await cron.vigilar(AHORA);
      expect(r.alerts).toBe(3);
      expect(events.emit).toHaveBeenCalledTimes(3);
    });

    it('4 o más avisos nuevos salen como uno solo con la cantidad y los nombres', async () => {
      const { cron, events } = armar(procesosConFalla(4));
      const r = await cron.vigilar(AHORA);
      expect(r.alerts).toBe(4);
      expect(events.emit).toHaveBeenCalledTimes(1);
      const e = eventoDe(events);
      expect(e.kind).toBe('process_run_alert');
      expect(e.title).toBe('Procesos automáticos: 4 avisos');
      expect(e.body).toContain('4 procesos necesitan atención');
      expect(e.body).toContain('terminó con error');
      expect(e.dedupeKey).toMatch(
        /^process-run-resumen:2026-11-03:[0-9a-f]{16}$/,
      );
    });

    it('con más de 8 nombres el resumen dice «y N más»', async () => {
      const { cron, events } = armar(procesosConFalla(10));
      await cron.vigilar(AHORA);
      expect(eventoDe(events).body).toContain('; y 2 más.');
    });

    it('los avisos de una empresa dicen de cuál', async () => {
      const estados = [
        ProcessName.CYLINDER_RECOVERY,
        ProcessName.STOCK_LOW_ALERT,
        ProcessName.FLEET_ALERTS,
        ProcessName.LEAD_REMINDER,
      ].map((proceso) => ({
        proceso,
        distributorId: 'd2',
        salud: ProcessHealth.FAILED,
      }));
      const { cron, events } = armar(estados);
      await cron.vigilar(AHORA);
      expect(eventoDe(events).body).toContain('de Empresa 2');
    });

    it('en las pasadas siguientes del día no repite los ya incluidos, pero sí avisa lo nuevo', async () => {
      const { cron, events, service } = armar(procesosConFalla(4));
      await cron.vigilar(AHORA);
      events.emit.mockClear();
      await cron.vigilar(AHORA);
      expect(events.emit).not.toHaveBeenCalled();
      // Aparece uno más: sale solo (uno nuevo no alcanza para resumir).
      service.estados.mockResolvedValue(
        procesosConFalla(5).map((e) => ({
          ...e,
          ultima: null,
          ultimaBuena: null,
        })),
      );
      await cron.vigilar(AHORA);
      expect(events.emit).toHaveBeenCalledTimes(1);
      expect(eventoDe(events).dedupeKey).toContain(
        ProcessName.DRIVER_CASH_ALERT,
      );
    });

    it('al día siguiente se vuelve a avisar', async () => {
      const { cron, events } = armar(procesosConFalla(4));
      await cron.vigilar(AHORA);
      events.emit.mockClear();
      await cron.vigilar(new Date(AHORA.getTime() + 24 * 3600_000));
      expect(events.emit).toHaveBeenCalledTimes(1);
    });

    it.each([2, 4])(
      'si el aviso no llegó a guardarse, la pasada siguiente lo vuelve a pedir (%i alertas)',
      async (n) => {
        const { cron, events, bandeja } = armar(procesosConFalla(n));
        await cron.vigilar(AHORA);
        const pedidos = emitidos(events);
        events.emit.mockClear();
        bandeja.clear();
        await cron.vigilar(AHORA);
        expect(emitidos(events)).toEqual(pedidos);
      },
    );

    it('si Redis no responde avisa igual', async () => {
      const { cron, events, redis } = armar(procesosConFalla(4));
      redis.get.mockRejectedValue(new Error('sin conexión'));
      redis.setex.mockRejectedValue(new Error('sin conexión'));
      const r = await cron.vigilar(AHORA);
      expect(r.alerts).toBe(4);
      expect(events.emit).toHaveBeenCalledTimes(1);
    });
  });

  it('cierra como fallidas las corridas que quedaron en curso más de un día', async () => {
    const { cron, qb } = armar([]);
    const r = await cron.vigilar(AHORA);
    expect(r.closed).toBe(2);
    expect(qb.where).toHaveBeenCalledWith(
      expect.stringContaining('started_at < :corte'),
      {
        s: 'running',
        corte: new Date('2026-11-02T15:00:00Z'),
      },
    );
  });

  it('la purga conserva la última corrida de cada proceso y distribuidora', async () => {
    const { cron, repo } = armar([]);
    const r = await cron.purgar(AHORA);
    expect(r).toEqual({ purged: 5 });
    const [sql, [corte]] = repo.query.mock.calls[0] as [string, [Date]];
    expect(sql).toMatch(/EXISTS/);
    expect(sql).toMatch(/IS NOT DISTINCT FROM/);
    expect(corte).toEqual(new Date('2026-10-04T15:00:00Z'));
  });
});
