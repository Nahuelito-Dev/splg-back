import { ScheduledTasksSettingsService } from './scheduled-tasks-settings.service';
import { ModuleConfigService } from './module-config.service';
import { TechnicalSettingsService } from './technical-settings/technical-settings.service';
import { RedisService } from '../redis/redis.service';
import { ConfigurableProcess } from './entities/module-config.entity';
import {
  FRECUENCIAS_POR_DEFECTO,
  scheduledTasksDesde,
  scheduledTasksPorDefecto,
} from './scheduled-tasks-settings';

/** Redis y base en memoria, compartidos por las "instancias" de cada test. */
function entorno() {
  const claves = new Map<string, string>();
  const ttls = new Map<string, number>();
  const redis = {
    get: jest.fn((k: string) => Promise.resolve(claves.get(k) ?? null)),
    incr: jest.fn((k: string) => {
      const n = Number(claves.get(k) ?? 0) + 1;
      claves.set(k, String(n));
      return Promise.resolve(n);
    }),
    del: jest.fn((k: string) => {
      claves.delete(k);
      return Promise.resolve();
    }),
    setIfAbsentMs: jest.fn((k: string, ms: number) => {
      if (claves.has(k)) return Promise.resolve(false);
      claves.set(k, '1');
      ttls.set(k, ms);
      return Promise.resolve(true);
    }),
  };
  let guardado: Record<string, unknown> | null = null;
  const configs = {
    parametros: jest.fn(() => Promise.resolve(guardado)),
    fila: jest.fn(() =>
      Promise.resolve(guardado ? { params: guardado, updatedAt: null } : null),
    ),
    guardar: jest.fn(
      (
        _d: string,
        _m: ConfigurableProcess,
        params: Record<string, unknown>,
      ) => {
        guardado = params;
        return Promise.resolve();
      },
    ),
  };
  const general: Record<string, number> = {};
  const propios: Record<string, Record<string, number>> = {};
  const cambiar = async (cambio: () => void) => {
    cambio();
    await redis.incr('technical-settings:gen');
  };
  const tecnicos = {
    vigentes: jest.fn((d: string) =>
      Promise.resolve({
        valores: { ...FRECUENCIAS_POR_DEFECTO, ...general, ...propios[d] },
        updatedAt: null,
        updatedByUserId: null,
      }),
    ),
    generacion: jest.fn(async () =>
      String((await redis.get('technical-settings:gen')) ?? 0),
    ),
    fijar: jest.fn(
      (
        cambios: Array<{ key: string; distributorId: string; value: number }>,
      ) =>
        cambios.length === 0
          ? Promise.resolve()
          : cambiar(() => {
              for (const c of cambios) {
                (propios[c.distributorId] ??= {})[c.key.split('.')[1]] =
                  c.value;
              }
            }),
    ),
  };
  const fijarGeneral = (valores: Record<string, number>) =>
    cambiar(() => Object.assign(general, valores));
  const nuevaInstancia = () =>
    new ScheduledTasksSettingsService(
      configs as unknown as ModuleConfigService,
      redis as unknown as RedisService,
      tecnicos as unknown as TechnicalSettingsService,
    );
  return {
    claves,
    ttls,
    redis,
    configs,
    tecnicos,
    fijarGeneral,
    nuevaInstancia,
  };
}

describe('ScheduledTasksSettingsService (CU-173)', () => {
  let e: ReturnType<typeof entorno>;
  let service: ScheduledTasksSettingsService;

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-10-15T12:00:00Z') });
    e = entorno();
    service = e.nuevaInstancia();
  });
  afterEach(() => jest.useRealTimers());

  it('los valores por omisión: 60 s, 10 min, 2 h, 15 min y las 8', () => {
    expect(scheduledTasksPorDefecto()).toEqual({
      dispatchRetrySeconds: 60,
      reservationActivationSeconds: 600,
      unpaidReservationExpirySeconds: 7200,
      unpaidMercadoPagoExpirySeconds: 900,
      fleetAlertHour: 8,
    });
  });

  describe('distribuidorasQueCorren', () => {
    it('con el intervalo configurado igual al tic corre siempre y no usa marcas', async () => {
      await e.fijarGeneral({ dispatchRetrySeconds: 15 });
      const corren = await service.distribuidorasQueCorren(
        'dispatchRetrySeconds',
        ['d1', 'd2'],
      );
      expect([...corren]).toEqual(['d1', 'd2']);
      expect(e.redis.setIfAbsentMs).not.toHaveBeenCalled();
    });

    it('con intervalo mayor le toca si no hay marca; la deja con vencimiento medio tic antes del intervalo y con el intervalo en la clave', async () => {
      await service.guardarDeLaPlataforma(
        'd1',
        { dispatchRetrySeconds: 60 },
        'u1',
      );

      const corren = await service.distribuidorasQueCorren(
        'dispatchRetrySeconds',
        ['d1'],
      );

      expect([...corren]).toEqual(['d1']);
      expect(e.redis.setIfAbsentMs).toHaveBeenCalledWith(
        'scheduled-task:dispatchRetrySeconds:d1:60',
        60_000 - 7_500,
      );
    });

    it('no le toca mientras la marca siga viva', async () => {
      await service.guardarDeLaPlataforma(
        'd1',
        { dispatchRetrySeconds: 60 },
        'u1',
      );
      await service.distribuidorasQueCorren('dispatchRetrySeconds', ['d1']);

      const segundo = await service.distribuidorasQueCorren(
        'dispatchRetrySeconds',
        ['d1'],
      );
      expect(segundo.size).toBe(0);
    });

    it('cada distribuidora se decide una sola vez aunque venga repetida', async () => {
      await service.guardarDeLaPlataforma(
        'd1',
        { dispatchRetrySeconds: 60 },
        'u1',
      );
      await service.distribuidorasQueCorren('dispatchRetrySeconds', [
        'd1',
        'd1',
      ]);
      expect(e.redis.setIfAbsentMs).toHaveBeenCalledTimes(1);
    });

    it('la marca es por tarea y por distribuidora', async () => {
      await service.guardarDeLaPlataforma(
        'd1',
        {
          reservationActivationSeconds: 600,
          unpaidReservationExpirySeconds: 7200,
        },
        'u1',
      );
      await service.distribuidorasQueCorren('reservationActivationSeconds', [
        'd1',
      ]);
      await service.distribuidorasQueCorren('unpaidReservationExpirySeconds', [
        'd1',
      ]);
      expect(
        (e.redis.setIfAbsentMs.mock.calls as Array<[string, number]>).map(
          (c) => c[0],
        ),
      ).toEqual([
        'scheduled-task:reservationActivationSeconds:d1:600',
        'scheduled-task:unpaidReservationExpirySeconds:d1:7200',
      ]);
    });
  });

  describe('liberarMarca', () => {
    it('borra la marca de esa distribuidora: no pierde un intervalo entero', async () => {
      await service.guardarDeLaPlataforma(
        'd1',
        { dispatchRetrySeconds: 60 },
        'u1',
      );
      await service.distribuidorasQueCorren('dispatchRetrySeconds', ['d1']);

      await service.liberarMarca('dispatchRetrySeconds', 'd1');

      const otra = await service.distribuidorasQueCorren(
        'dispatchRetrySeconds',
        ['d1'],
      );
      expect([...otra]).toEqual(['d1']);
    });
  });

  describe('cambios en caliente (varias instancias)', () => {
    it('un cambio en una instancia: el tic de OTRA con la copia vieja respeta el intervalo nuevo', async () => {
      const a = e.nuevaInstancia();
      const b = e.nuevaInstancia();
      expect((await b.obtener('d1')).dispatchRetrySeconds).toBe(60);

      await a.guardarDeLaPlataforma('d1', { dispatchRetrySeconds: 120 }, 'u1');

      expect((await b.obtener('d1')).dispatchRetrySeconds).toBe(120);
      const corre = () =>
        b.distribuidorasQueCorren('dispatchRetrySeconds', ['d1']);
      expect([...(await corre())]).toEqual(['d1']);
      expect((await corre()).size).toBe(0);
    });

    it('la marca del intervalo anterior no frena al nuevo', async () => {
      await service.distribuidorasQueCorren('dispatchRetrySeconds', ['d1']);
      await service.guardarDeLaPlataforma(
        'd1',
        { dispatchRetrySeconds: 30 },
        'u1',
      );
      const corren = await service.distribuidorasQueCorren(
        'dispatchRetrySeconds',
        ['d1'],
      );
      expect([...corren]).toEqual(['d1']);
    });

    it('el valor general alcanza a todas las empresas sin valor propio', async () => {
      await service.guardarDeLaPlataforma(
        'd1',
        { dispatchRetrySeconds: 45 },
        'u1',
      );
      await service.obtener('d2');

      await e.fijarGeneral({ dispatchRetrySeconds: 30 });

      expect((await service.obtener('d1')).dispatchRetrySeconds).toBe(45);
      expect((await service.obtener('d2')).dispatchRetrySeconds).toBe(30);
    });

    it('la excepción de una empresa no cambia ni adelanta el ciclo de otra', async () => {
      await service.distribuidorasQueCorren('dispatchRetrySeconds', ['d2']);
      await service.guardarDeLaPlataforma(
        'd1',
        { dispatchRetrySeconds: 30 },
        'u1',
      );
      expect((await service.obtener('d2')).dispatchRetrySeconds).toBe(60);
      const otra = await service.distribuidorasQueCorren(
        'dispatchRetrySeconds',
        ['d2'],
      );
      expect(otra.size).toBe(0);
    });
  });

  describe('lo que fija la empresa: la hora del aviso', () => {
    it('guarda sólo la hora, con quién la modificó', async () => {
      const r = await service.guardarHoraDeLaEmpresa(
        'd1',
        { fleetAlertHour: 20 },
        'admin',
      );
      expect(e.configs.guardar).toHaveBeenCalledWith(
        'd1',
        ConfigurableProcess.SCHEDULED_TASKS,
        { fleetAlertHour: 20 },
        'admin',
      );
      expect(r).toMatchObject({
        dispatchRetrySeconds: 60,
        fleetAlertHour: 20,
        isDefault: false,
      });
    });

    it('sin hora en el cuerpo no escribe nada', async () => {
      const r = await service.guardarHoraDeLaEmpresa('d1', {}, 'admin');
      expect(e.configs.guardar).not.toHaveBeenCalled();
      expect(r.isDefault).toBe(true);
    });

    it('otra instancia ve la hora nueva sin esperar el minuto', async () => {
      const b = e.nuevaInstancia();
      await b.obtener('d1');
      await service.guardarHoraDeLaEmpresa(
        'd1',
        { fleetAlertHour: 6 },
        'admin',
      );
      expect((await b.obtener('d1')).fleetAlertHour).toBe(6);
    });
  });

  describe('rutas anteriores a la v3', () => {
    it('v1 acepta las frecuencias vigentes y guarda sólo la hora', async () => {
      await e.fijarGeneral({ unpaidMercadoPagoExpirySeconds: 3600 });
      const r = await service.guardarDeLaEmpresaV1(
        'd1',
        {
          dispatchRetrySeconds: 60,
          unpaidMercadoPagoExpirySeconds: 3600,
          fleetAlertHour: 20,
        },
        'admin',
      );
      expect(e.configs.guardar).toHaveBeenCalledWith(
        'd1',
        ConfigurableProcess.SCHEDULED_TASKS,
        { fleetAlertHour: 20 },
        'admin',
      );
      expect(e.tecnicos.fijar).not.toHaveBeenCalled();
      expect(r.fleetAlertHour).toBe(20);
    });

    it('v1 rechaza una frecuencia distinta de la vigente y no escribe', async () => {
      await expect(
        service.guardarDeLaEmpresaV1(
          'd1',
          { dispatchRetrySeconds: 30, fleetAlertHour: 20 },
          'admin',
        ),
      ).rejects.toMatchObject({
        response: {
          statusCode: 400,
          message:
            'Las frecuencias de las tareas programadas las fija la plataforma',
          code: 'SCHEDULED_TASKS_PLATFORM_OWNED',
        },
      });
      expect(e.configs.guardar).not.toHaveBeenCalled();
    });

    it('v2 de la plataforma: deja como excepción sólo lo que cambia y no toca la hora', async () => {
      const r = await service.guardarDeLaPlataforma(
        'd1',
        {
          dispatchRetrySeconds: 45,
          reservationActivationSeconds: 600,
          fleetAlertHour: 22,
        } as never,
        'super',
      );
      expect(e.tecnicos.fijar).toHaveBeenCalledWith([
        expect.objectContaining({
          key: 'scheduled_tasks.dispatchRetrySeconds',
          distributorId: 'd1',
          value: 45,
          actorUserId: 'super',
        }),
      ]);
      expect(e.configs.guardar).not.toHaveBeenCalled();
      expect(r).toMatchObject({ dispatchRetrySeconds: 45, fleetAlertHour: 8 });
    });
  });

  it('copia en memoria de un minuto por distribuidora', async () => {
    await service.obtener('d1');
    jest.advanceTimersByTime(59_000);
    await service.obtener('d1');
    expect(e.configs.parametros).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(2_000);
    await service.obtener('d1');
    expect(e.configs.parametros).toHaveBeenCalledTimes(2);
  });

  it('esLaHoraDelAvisoDeFlota compara con la hora configurada (8 por omisión)', async () => {
    expect(await service.esLaHoraDelAvisoDeFlota('d1', 8)).toBe(true);
    expect(await service.esLaHoraDelAvisoDeFlota('d1', 9)).toBe(false);
    await service.guardarHoraDeLaEmpresa('d2', { fleetAlertHour: 20 }, 'u1');
    expect(await service.esLaHoraDelAvisoDeFlota('d2', 20)).toBe(true);
  });

  it('un JSON guardado inválido cae al valor por omisión (reintento > 5 min incluido)', () => {
    expect(
      scheduledTasksDesde({
        dispatchRetrySeconds: 600,
        fleetAlertHour: 30,
        reservationActivationSeconds: 600,
      }),
    ).toEqual({
      ...scheduledTasksPorDefecto(),
      reservationActivationSeconds: 600,
    });
  });
});
