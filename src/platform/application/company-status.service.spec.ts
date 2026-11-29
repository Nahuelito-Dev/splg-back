import { HttpException } from '@nestjs/common';
import {
  ACTOR_SIN_NOMBRE,
  CompanyStatusService,
  TRANSICIONES,
  reflejoEnLaDistribuidora,
  validarTransicion,
} from './company-status.service';
import { CompanyOperationalStatus as E } from '../dto/company-status.dto';
import { EVENTO_EMPRESA_SUSPENDIDA } from '../../common/events/empresa-suspendida.event';
import { SubscriptionStatus } from '../modules/entities/distributor-subscription.entity';

const ID = '2f1e8a5d-23e7-4a7e-9342-4e12e3b6a1f7';
const ACTOR = '7c0a1b2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const CREADA = new Date('2026-11-28T12:00:00Z');

function armar(
  status = 'active',
  owned = false,
  nombre: string | null = 'Ana Plataforma',
) {
  const manager = { query: jest.fn() };
  const dataSource = {
    transaction: jest.fn((fn: (m: typeof manager) => Promise<unknown>) =>
      fn(manager),
    ),
    query: jest.fn(),
  };
  const acceso = {
    invalidarAntesDelCambio: jest.fn().mockResolvedValue(undefined),
    invalidarConReintentos: jest.fn().mockResolvedValue(true),
  };
  const eventos = { emit: jest.fn() };
  manager.query.mockImplementation((sql: string, params: unknown[]) => {
    if (sql.includes('FOR UPDATE')) {
      return Promise.resolve([{ status, owned_by_platform: owned }]);
    }
    if (sql.includes('FROM "user"')) {
      return Promise.resolve(
        nombre === undefined ? [] : [{ full_name: nombre }],
      );
    }
    if (sql.includes('INSERT INTO "company_status_history"')) {
      return Promise.resolve([
        {
          id: 'h-1',
          previous_status: params[1],
          new_status: params[2],
          reason: params[3],
          actor_user_id: params[4],
          actor_name: params[5],
          created_at: CREADA,
        },
      ]);
    }
    return Promise.resolve([]);
  });
  const service = new CompanyStatusService(
    dataSource as never,
    acceso as never,
    eventos as never,
  );
  return { service, manager, dataSource, acceso, eventos };
}

const llamadas = (m: { query: jest.Mock }) =>
  m.query.mock.calls as Array<[string, unknown[]]>;

async function codigo(p: Promise<unknown>): Promise<[number, string] | null> {
  try {
    await p;
    return null;
  } catch (e) {
    if (!(e instanceof HttpException)) throw e;
    return [e.getStatus(), (e.getResponse() as { code: string }).code];
  }
}

/** El `[status, code]` que tira `fn`, o null si no tira. */
function rechazo(fn: () => unknown): [number, string] | null {
  try {
    fn();
    return null;
  } catch (e) {
    if (!(e instanceof HttpException)) throw e;
    return [e.getStatus(), (e.getResponse() as { code: string }).code];
  }
}

describe('máquina de estados de la empresa', () => {
  it('los estados manuales son exactamente trial, active y suspended, y existen en la suscripción', () => {
    expect(Object.values(E).sort()).toEqual(['active', 'suspended', 'trial']);
    for (const v of Object.values(E)) {
      expect(Object.values(SubscriptionStatus)).toContain(v);
    }
  });

  it('las transiciones son exactamente las del contrato', () => {
    expect(TRANSICIONES).toEqual({
      active: ['trial', 'suspended'],
      trial: ['active', 'suspended'],
      suspended: ['active', 'trial'],
    });
  });

  it.each([
    ['active', E.SUSPENDED],
    ['active', E.TRIAL],
    ['trial', E.ACTIVE],
    ['trial', E.SUSPENDED],
    ['suspended', E.ACTIVE],
    ['suspended', E.TRIAL],
  ])('%s → %s pasa', (desde, hacia) => {
    expect(validarTransicion(desde, hacia, false)).toBe(desde);
  });

  it.each([['active'], ['trial'], ['suspended']])(
    '%s → mismo estado: 409 COMPANY_STATUS_UNCHANGED',
    (estado) => {
      expect(
        rechazo(() => validarTransicion(estado, estado as E, false)),
      ).toEqual([409, 'COMPANY_STATUS_UNCHANGED']);
    },
  );

  it.each([['past_due'], ['restricted'], ['cancelled'], ['desconocido']])(
    'desde %s (facturación): 409 COMPANY_STATUS_NOT_MANAGEABLE, no 500',
    (estado) => {
      for (const hacia of [E.ACTIVE, E.TRIAL, E.SUSPENDED]) {
        expect(rechazo(() => validarTransicion(estado, hacia, false))).toEqual([
          409,
          'COMPANY_STATUS_NOT_MANAGEABLE',
        ]);
      }
    },
  );

  it('estado heredado de Object.prototype tampoco es manejable', () => {
    expect(
      rechazo(() => validarTransicion('toString', E.ACTIVE, false)),
    ).toEqual([409, 'COMPANY_STATUS_NOT_MANAGEABLE']);
  });

  it('la empresa propia no se suspende (desde active ni trial), pero sí pasa a prueba', () => {
    for (const desde of ['active', 'trial']) {
      expect(
        rechazo(() => validarTransicion(desde, E.SUSPENDED, true)),
      ).toEqual([409, 'PLATFORM_COMPANY_CANNOT_BE_SUSPENDED']);
    }
    expect(validarTransicion('active', E.TRIAL, true)).toBe('active');
  });

  it('un camino que la tabla no tiene: 409 COMPANY_STATUS_TRANSITION_INVALID', () => {
    const sinPruebaDesdeSuspendida = {
      ...TRANSICIONES,
      suspended: [E.ACTIVE],
    } as typeof TRANSICIONES;
    expect(
      rechazo(() =>
        validarTransicion(
          'suspended',
          E.TRIAL,
          false,
          sinPruebaDesdeSuspendida,
        ),
      ),
    ).toEqual([409, 'COMPANY_STATUS_TRANSITION_INVALID']);
    expect(
      validarTransicion('suspended', E.ACTIVE, false, sinPruebaDesdeSuspendida),
    ).toBe('suspended');
  });

  it('el reflejo en distributor.status: suspended sólo para suspendida', () => {
    expect(reflejoEnLaDistribuidora(E.SUSPENDED)).toBe('suspended');
    expect(reflejoEnLaDistribuidora(E.ACTIVE)).toBe('active');
    expect(reflejoEnLaDistribuidora(E.TRIAL)).toBe('active');
  });
});

describe('CompanyStatusService.cambiar', () => {
  it('suspende: bloquea, escribe la suscripción, el reflejo y el historial en una transacción; después invalida y avisa', async () => {
    const { service, manager, dataSource, acceso, eventos } = armar();
    const r = await service.cambiar(ID, E.SUSPENDED, 'Falta de pago', ACTOR);

    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    const sql = llamadas(manager);
    expect(sql[0][0]).toContain('FOR UPDATE OF d, s');
    expect(sql[0][0]).toContain('"deletedAt" IS NULL');
    expect(sql).toContainEqual([
      expect.stringContaining(
        'UPDATE "distributor_subscription" SET "status" = $2',
      ),
      [ID, 'suspended'],
    ]);
    expect(sql).toContainEqual([
      expect.stringContaining('UPDATE "distributor" SET "status" = $2'),
      [ID, 'suspended'],
    ]);
    expect(sql).toContainEqual([
      expect.stringContaining('INSERT INTO "company_status_history"'),
      [ID, 'active', 'suspended', 'Falta de pago', ACTOR, 'Ana Plataforma'],
    ]);
    expect(acceso.invalidarConReintentos).toHaveBeenCalledWith(ID);
    expect(eventos.emit).toHaveBeenCalledWith(
      EVENTO_EMPRESA_SUSPENDIDA,
      expect.objectContaining({ distributorId: ID }),
    );
    expect(r).toEqual({
      status: 'suspended',
      lastStatusChange: {
        id: 'h-1',
        previousStatus: 'active',
        newStatus: 'suspended',
        reason: 'Falta de pago',
        actor: { id: ACTOR, name: 'Ana Plataforma' },
        createdAt: CREADA,
      },
    });
  });

  it('el aviso a los sockets sale después de invalidar la caché', async () => {
    const { service, acceso, eventos } = armar();
    const orden: string[] = [];
    acceso.invalidarConReintentos.mockImplementation(() => {
      orden.push('invalidar');
      return Promise.resolve(true);
    });
    eventos.emit.mockImplementation(() => orden.push('emitir'));
    await service.cambiar(ID, E.SUSPENDED, 'Falta de pago', ACTOR);
    expect(orden).toEqual(['invalidar', 'emitir']);
  });

  it('reactivar: la suscripción vuelve a active, el reflejo a active, no corta sockets', async () => {
    const { service, manager, acceso, eventos } = armar('suspended');
    await service.cambiar(ID, E.ACTIVE, 'Regularizó el pago', ACTOR);
    const sql = llamadas(manager);
    expect(sql).toContainEqual([
      expect.stringContaining('UPDATE "distributor_subscription"'),
      [ID, 'active'],
    ]);
    expect(sql).toContainEqual([
      expect.stringContaining('UPDATE "distributor"'),
      [ID, 'active'],
    ]);
    expect(acceso.invalidarConReintentos).toHaveBeenCalledWith(ID);
    expect(eventos.emit).not.toHaveBeenCalled();
  });

  it('pasar a prueba: la suscripción queda trial y la distribuidora active (opera)', async () => {
    const { service, manager } = armar('active');
    const r = await service.cambiar(ID, E.TRIAL, 'Prueba de 30 días', ACTOR);
    const sql = llamadas(manager);
    expect(sql).toContainEqual([
      expect.stringContaining('UPDATE "distributor_subscription"'),
      [ID, 'trial'],
    ]);
    expect(sql).toContainEqual([
      expect.stringContaining('UPDATE "distributor" SET'),
      [ID, 'active'],
    ]);
    expect(r.lastStatusChange).toMatchObject({
      previousStatus: 'active',
      newStatus: 'trial',
    });
  });

  it('actor sin nombre: queda «Administrador general»', async () => {
    const { service, manager } = armar('active', false, '  ');
    await service.cambiar(ID, E.TRIAL, 'Prueba de 30 días', ACTOR);
    expect(llamadas(manager)).toContainEqual([
      expect.stringContaining('INSERT INTO "company_status_history"'),
      [ID, 'active', 'trial', 'Prueba de 30 días', ACTOR, ACTOR_SIN_NOMBRE],
    ]);
  });

  it.each([
    ['empresa inexistente o dada de baja', 'none', 404, 'COMPANY_NOT_FOUND'],
    ['mismo estado', 'active', 409, 'COMPANY_STATUS_UNCHANGED'],
    ['estado de facturación', 'past_due', 409, 'COMPANY_STATUS_NOT_MANAGEABLE'],
  ])(
    '%s: %s sin escribir, sin invalidar ni avisar',
    async (_n, estado, http, code) => {
      const { service, manager, acceso, eventos } = armar(estado);
      if (estado === 'none') {
        manager.query.mockResolvedValueOnce([]);
      }
      expect(
        await codigo(service.cambiar(ID, E.ACTIVE, 'Motivo suficiente', ACTOR)),
      ).toEqual([http, code]);
      expect(
        llamadas(manager).filter(([sql]) => /^\s*(UPDATE|INSERT)/.test(sql)),
      ).toEqual([]);
      expect(acceso.invalidarConReintentos).not.toHaveBeenCalled();
      expect(eventos.emit).not.toHaveBeenCalled();
    },
  );

  it('empresa propia: 409 al suspender, sin escribir', async () => {
    const { service, manager, acceso } = armar('active', true);
    expect(
      await codigo(
        service.cambiar(ID, E.SUSPENDED, 'Motivo suficiente', ACTOR),
      ),
    ).toEqual([409, 'PLATFORM_COMPANY_CANNOT_BE_SUSPENDED']);
    expect(
      llamadas(manager).filter(([sql]) => /^\s*(UPDATE|INSERT)/.test(sql)),
    ).toEqual([]);
    expect(acceso.invalidarConReintentos).not.toHaveBeenCalled();
  });

  it('primer tiempo: invalida dentro de la transacción ANTES de escribir; si Redis no responde, 503 sin escribir nada', async () => {
    const { service, manager, acceso, eventos } = armar();
    const orden: string[] = [];
    acceso.invalidarAntesDelCambio.mockImplementation(() => {
      orden.push('antes');
      return Promise.resolve();
    });
    manager.query.mockImplementationOnce(() => {
      orden.push('lock');
      return Promise.resolve([{ status: 'active', owned_by_platform: false }]);
    });
    await service.cambiar(ID, E.SUSPENDED, 'Falta de pago', ACTOR);
    const escrituras = llamadas(manager)
      .map(([sql]) => sql)
      .filter((sql) => /^\s*(UPDATE|INSERT)/.test(sql));
    expect(orden).toEqual(['lock', 'antes']);
    expect(escrituras).toHaveLength(3);
    expect(acceso.invalidarAntesDelCambio).toHaveBeenCalledWith(ID);
    expect(
      acceso.invalidarAntesDelCambio.mock.invocationCallOrder[0],
    ).toBeLessThan(
      manager.query.mock.invocationCallOrder[
        llamadas(manager).findIndex(([sql]) => sql.startsWith('UPDATE'))
      ],
    );

    const otro = armar();
    otro.acceso.invalidarAntesDelCambio.mockRejectedValue(
      Object.assign(new Error('redis caído'), { status: 503 }),
    );
    await expect(
      otro.service.cambiar(ID, E.SUSPENDED, 'Falta de pago', ACTOR),
    ).rejects.toThrow('redis caído');
    expect(
      llamadas(otro.manager).filter(([sql]) => /^\s*(UPDATE|INSERT)/.test(sql)),
    ).toEqual([]);
    expect(otro.acceso.invalidarConReintentos).not.toHaveBeenCalled();
    expect(otro.eventos.emit).not.toHaveBeenCalled();
    expect(eventos.emit).toHaveBeenCalled();
  });

  it('si la transacción falla (p. ej. el INSERT), no invalida la caché ni avisa', async () => {
    const { service, dataSource, acceso, eventos } = armar();
    dataSource.transaction.mockRejectedValueOnce(new Error('base caída'));
    await expect(
      service.cambiar(ID, E.SUSPENDED, 'Falta de pago', ACTOR),
    ).rejects.toThrow('base caída');
    expect(acceso.invalidarConReintentos).not.toHaveBeenCalled();
    expect(eventos.emit).not.toHaveBeenCalled();
  });
});

describe('CompanyStatusService.historial', () => {
  it('404 COMPANY_NOT_FOUND si la empresa no existe o está dada de baja', async () => {
    const { service, dataSource } = armar();
    dataSource.query.mockResolvedValue([]);
    expect(await codigo(service.historial(ID, 20, 0))).toEqual([
      404,
      'COMPANY_NOT_FOUND',
    ]);
    expect(dataSource.query).toHaveBeenCalledTimes(1);
  });

  it('pagina con LIMIT/OFFSET y el total sale de un COUNT aparte (no 0 fuera de rango)', async () => {
    const { service, dataSource } = armar();
    dataSource.query.mockImplementation((sql: string) => {
      if (sql.includes('"deletedAt" IS NULL'))
        return Promise.resolve([{ id: ID }]);
      if (sql.includes('COUNT(*)')) return Promise.resolve([{ total: '7' }]);
      return Promise.resolve([]);
    });
    const r = await service.historial(ID, 20, 40);
    expect(r).toEqual({ items: [], total: 7, limit: 20, offset: 40 });
    const items = (
      dataSource.query.mock.calls as Array<[string, unknown[]]>
    ).find(([sql]) => sql.includes('LIMIT $2 OFFSET $3'));
    expect(items?.[0]).toContain('ORDER BY "created_at" DESC');
    expect(items?.[1]).toEqual([ID, 20, 40]);
    expect(items?.[0]).not.toContain('OVER');
  });

  it('mapea cada fila: anterior, nuevo, motivo, actor (id y nombre; null en la migración) y fecha', async () => {
    const { service, dataSource } = armar();
    dataSource.query.mockImplementation((sql: string) => {
      if (sql.includes('"deletedAt" IS NULL'))
        return Promise.resolve([{ id: ID }]);
      if (sql.includes('COUNT(*)')) return Promise.resolve([{ total: 2 }]);
      return Promise.resolve([
        {
          id: 'h-2',
          previous_status: 'suspended',
          new_status: 'active',
          reason: 'Regularizó',
          actor_user_id: ACTOR,
          actor_name: 'Ana',
          created_at: '2026-11-28T13:00:00.000Z',
        },
        {
          id: 'h-1',
          previous_status: 'active',
          new_status: 'suspended',
          reason: 'Migración',
          actor_user_id: null,
          actor_name: 'Migración de datos',
          created_at: '2026-11-01T00:00:00.000Z',
        },
      ]);
    });
    const r = await service.historial(ID, 20, 0);
    expect(r.total).toBe(2);
    expect(r.items).toEqual([
      {
        id: 'h-2',
        previousStatus: 'suspended',
        newStatus: 'active',
        reason: 'Regularizó',
        actor: { id: ACTOR, name: 'Ana' },
        createdAt: new Date('2026-11-28T13:00:00.000Z'),
      },
      {
        id: 'h-1',
        previousStatus: 'active',
        newStatus: 'suspended',
        reason: 'Migración',
        actor: { id: null, name: 'Migración de datos' },
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
      },
    ]);
  });
});
