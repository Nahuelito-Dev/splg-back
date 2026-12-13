import type { ConfigService } from '@nestjs/config';
import { ConflictException } from '@nestjs/common';
import type { DataSource, EntityManager } from 'typeorm';
import { asegurarUidVinculable } from '../../firebase/vinculo-de-uid';
import { ProcessName } from '../../process-run/domain/process-catalog';
import { OnboardingRunStatus } from './entities/onboarding-run.entity';
import {
  ABANDONO_POR_DEFECTO_MIN,
  OnboardingCleanupCron,
} from './onboarding-cleanup.cron';
import {
  ALTA_ABANDONADA,
  ESPERA_MAXIMA_DE_FIREBASE_MS,
  INTENTOS_DE_BORRADO,
  LOTE_DE_LIMPIEZA,
  OnboardingCleanupService,
  type AltaALimpiar,
} from './onboarding-cleanup.service';

const CREADA = '2026-12-05T10:00:00.000Z';

function alta(parcial: Partial<AltaALimpiar> = {}): AltaALimpiar {
  return {
    onboarding_id: 'alta-1',
    idempotency_key: 'clave-1',
    status: OnboardingRunStatus.FAILED,
    orphan_firebase_uid: 'fb-1',
    email: 'ana@gasdelsur.com',
    created_at: CREADA,
    ...parcial,
  };
}

const LIGADA = 'FROM "user" WHERE "firebase_uid"';
const LOCK = 'pg_advisory_xact_lock';

describe('OnboardingCleanupService', () => {
  const consultas: Array<[string, unknown[] | undefined]> = [];
  const enTransaccion: Array<[string, unknown[] | undefined]> = [];
  /** Lo que devuelve cada consulta, por un texto que la identifica. */
  let filas: Record<string, unknown>;

  let ligadas: (uid: string) => boolean;
  const manager = {
    query: jest.fn((sql: string, p?: unknown[]) => {
      enTransaccion.push([sql, p]);
      if (sql.includes(LIGADA)) {
        return Promise.resolve(ligadas(p?.[0] as string) ? [{}] : []);
      }
      return Promise.resolve([]);
    }),
  };
  const dataSource = {
    query: jest.fn((sql: string, p?: unknown[]) => {
      consultas.push([sql, p]);
      const clave = Object.keys(filas).find((k) => sql.includes(k));
      return Promise.resolve(clave ? filas[clave] : []);
    }),
    transaction: jest.fn((cb: (m: typeof manager) => Promise<unknown>) =>
      cb(manager),
    ),
  };
  const firebase = { deleteUser: jest.fn(), getUserByEmail: jest.fn() };
  const marcas = new Map<string, string>();
  const redis = {
    get: jest.fn((k: string) => Promise.resolve(marcas.get(k) ?? null)),
    setex: jest.fn((k: string, _s: number, v: string) => {
      marcas.set(k, v);
      return Promise.resolve();
    }),
    del: jest.fn((k: string) => {
      marcas.delete(k);
      return Promise.resolve();
    }),
    withLock: jest.fn(
      async (_clave: string, _ms: number, fn: () => Promise<unknown>) => ({
        obtenido: true,
        valor: await fn(),
      }),
    ),
  };
  const servicio = new OnboardingCleanupService(
    dataSource as unknown as DataSource,
    firebase as never,
    redis as never,
  );
  servicio.esperaEntreIntentosMs = 0;

  const sqlDe = (
    lista: Array<[string, unknown[] | undefined]>,
    texto: string,
  ) => lista.filter(([sql]) => sql.includes(texto));
  /** El cierre de un intento pending (UPDATE: TypeORM devuelve [filas, cantidad]). */
  const CIERRE = `SET "status" = 'failed', "error" = $2`;
  const DESANOTA = `SET "orphan_firebase_uid" = NULL`;
  const auditoria = () =>
    enTransaccion.find(([sql]) => sql.includes('INSERT INTO "audit"'));

  beforeEach(() => {
    jest.clearAllMocks();
    consultas.length = 0;
    enTransaccion.length = 0;
    filas = {};
    marcas.clear();
    ligadas = () => false;
    firebase.deleteUser.mockResolvedValue(undefined);
    firebase.getUserByEmail.mockRejectedValue({ code: 'auth/user-not-found' });
  });

  describe('limpiar una fallida con cuenta huérfana', () => {
    it('borra la cuenta, la desanota y deja constancia en la auditoría', async () => {
      expect(await servicio.limpiar(alta())).toBe('deleted');
      expect(firebase.deleteUser).toHaveBeenCalledWith('fb-1');
      // Lock del uid → verificación → marca → borrado, en ese orden.
      expect(enTransaccion[0][0]).toBe("SET LOCAL lock_timeout = '10s'");
      expect(enTransaccion[1][0]).toContain(LOCK);
      expect(redis.setex).toHaveBeenCalledWith(
        'firebase:uid-borrado:fb-1',
        7 * 24 * 60 * 60,
        'alta-1',
      );
      expect(redis.setex.mock.invocationCallOrder[0]).toBeLessThan(
        firebase.deleteUser.mock.invocationCallOrder[0],
      );
      expect(marcas.has('firebase:uid-borrado:fb-1')).toBe(true);
      const [desanota] = sqlDe(enTransaccion, DESANOTA);
      expect(desanota[0]).toContain(
        `WHERE "onboarding_id" = $1 AND "status" = 'failed' AND "orphan_firebase_uid" = $2`,
      );
      expect(desanota[1]).toEqual(['alta-1', 'fb-1']);
      const detalle = JSON.parse(auditoria()?.[1]?.[7] as string) as unknown;
      expect(auditoria()?.[1]?.slice(1, 6)).toEqual([
        5,
        null,
        null,
        'OnboardingRun',
        'alta-1',
      ]);
      expect(detalle).toEqual([
        {
          field: 'firebase_account',
          old_value: 'fb-1',
          new_value: '[cuenta de Firebase borrada por la limpieza del alta]',
        },
      ]);
      // Una fallida no se vuelve a cerrar.
      expect(sqlDe(consultas, CIERRE)).toHaveLength(0);
    });

    it('nunca borra una cuenta ligada a un usuario de la base: sólo la desanota', async () => {
      ligadas = () => true;
      expect(await servicio.limpiar(alta())).toBe('linked');
      expect(firebase.deleteUser).not.toHaveBeenCalled();
      expect(sqlDe(enTransaccion, LIGADA)[0][1]).toEqual(['fb-1']);
      // La verificación corre con el lock del uid tomado.
      expect(enTransaccion[1]).toEqual([
        `SELECT pg_advisory_xact_lock(hashtext('firebase_uid:' || $1))`,
        ['fb-1'],
      ]);
      expect(marcas.size).toBe(0);
      expect(sqlDe(enTransaccion, DESANOTA)).toHaveLength(1);
      expect(auditoria()?.[1]?.[1]).toBe(2);
    });

    it('reintenta el borrado; si Firebase sigue sin contestar la deja anotada', async () => {
      firebase.deleteUser.mockRejectedValue(new Error('sin red'));
      expect(await servicio.limpiar(alta())).toBe('kept');
      expect(firebase.deleteUser).toHaveBeenCalledTimes(INTENTOS_DE_BORRADO);
      // La cuenta sigue viva: sin marca y sin desanotar.
      expect(marcas.size).toBe(0);
      expect(sqlDe(enTransaccion, DESANOTA)).toHaveLength(0);
    });

    it('si tampoco se puede quitar la marca, igual la deja anotada para la próxima corrida', async () => {
      firebase.deleteUser.mockRejectedValue(new Error('sin red'));
      redis.del.mockRejectedValueOnce(new Error('redis caído'));
      expect(await servicio.limpiar(alta())).toBe('kept');
      expect(redis.del).toHaveBeenCalledWith('firebase:uid-borrado:fb-1');
      expect(sqlDe(enTransaccion, DESANOTA)).toHaveLength(0);
    });

    /** Deja correr las promesas hasta que `deleteUser` va por su llamada `n`. */
    const hastaQueBorre = async (n: number) => {
      for (
        let i = 0;
        i < 100 && firebase.deleteUser.mock.calls.length < n;
        i++
      ) {
        await jest.advanceTimersByTimeAsync(1);
      }
      expect(firebase.deleteUser).toHaveBeenCalledTimes(n);
    };

    it('un deleteUser colgado cuenta como intento fallido a los 5 s y se reintenta', async () => {
      jest.useFakeTimers();
      try {
        firebase.deleteUser
          .mockReturnValueOnce(new Promise(() => undefined))
          .mockResolvedValueOnce(undefined);
        let resultado: string | undefined;
        const limpieza = servicio.limpiar(alta()).then((r) => {
          resultado = r;
        });
        await hastaQueBorre(1);
        await jest.advanceTimersByTimeAsync(ESPERA_MAXIMA_DE_FIREBASE_MS - 1);
        expect(firebase.deleteUser).toHaveBeenCalledTimes(1);
        expect(resultado).toBeUndefined();
        await jest.advanceTimersByTimeAsync(1);
        await hastaQueBorre(2);
        await jest.advanceTimersByTimeAsync(0);
        await limpieza;
        expect(firebase.deleteUser).toHaveBeenCalledTimes(2);
        expect(resultado).toBe('deleted');
      } finally {
        jest.useRealTimers();
      }
    });

    it('si Firebase queda colgado en todos los intentos, la cuenta queda anotada', async () => {
      jest.useFakeTimers();
      try {
        firebase.deleteUser.mockReturnValue(new Promise(() => undefined));
        const limpieza = servicio.limpiar(alta());
        for (let i = 1; i <= INTENTOS_DE_BORRADO; i++) {
          await hastaQueBorre(i);
          await jest.advanceTimersByTimeAsync(ESPERA_MAXIMA_DE_FIREBASE_MS);
        }
        expect(await limpieza).toBe('kept');
        expect(firebase.deleteUser).toHaveBeenCalledTimes(INTENTOS_DE_BORRADO);
      } finally {
        jest.useRealTimers();
      }
    });

    it('al segundo intento alcanza; una cuenta que ya no existe cuenta como borrada', async () => {
      firebase.deleteUser.mockRejectedValueOnce(new Error('sin red'));
      expect(await servicio.limpiar(alta())).toBe('deleted');
      expect(firebase.deleteUser).toHaveBeenCalledTimes(2);

      firebase.deleteUser.mockRejectedValueOnce({
        code: 'auth/user-not-found',
      });
      expect(await servicio.limpiar(alta())).toBe('deleted');
    });

    it('sin uid no hay nada que limpiar', async () => {
      expect(await servicio.limpiar(alta({ orphan_firebase_uid: null }))).toBe(
        'none',
      );
      expect(firebase.deleteUser).not.toHaveBeenCalled();
    });
  });

  describe('limpiar un intento pending abandonado', () => {
    it('cae entre Firebase y la base: lo cierra como abandonado ANTES de borrar la cuenta anotada', async () => {
      filas[CIERRE] = [[{ orphan_firebase_uid: 'fb-1' }], 1];
      expect(
        await servicio.limpiar(alta({ status: OnboardingRunStatus.PENDING })),
      ).toBe('deleted');
      const [cierre] = sqlDe(consultas, CIERRE);
      expect(cierre[0]).toContain(
        `WHERE "onboarding_id" = $1 AND "status" = 'pending'`,
      );
      expect(cierre[1]).toEqual(['alta-1', ALTA_ABANDONADA, 'fb-1']);
      expect(dataSource.query.mock.invocationCallOrder[0]).toBeLessThan(
        firebase.deleteUser.mock.invocationCallOrder[0],
      );
      expect(firebase.getUserByEmail).not.toHaveBeenCalled();
      expect(firebase.deleteUser).toHaveBeenCalledWith('fb-1');
    });

    it('si el alta lo completó o cerró mientras tanto, no toca nada', async () => {
      filas[CIERRE] = [[], 0];
      expect(
        await servicio.limpiar(alta({ status: OnboardingRunStatus.PENDING })),
      ).toBe('none');
      expect(firebase.deleteUser).not.toHaveBeenCalled();
    });

    it('sin uid anotado busca la cuenta del correo y la toma sólo si se creó después del intento', async () => {
      firebase.getUserByEmail.mockResolvedValue({
        uid: 'fb-9',
        metadata: { creationTime: 'Sat, 05 Dec 2026 10:00:03 GMT' },
      });
      filas[CIERRE] = [[{ orphan_firebase_uid: 'fb-9' }], 1];
      const pendiente = alta({
        status: OnboardingRunStatus.PENDING,
        orphan_firebase_uid: null,
      });
      expect(await servicio.limpiar(pendiente)).toBe('deleted');
      expect(firebase.getUserByEmail).toHaveBeenCalledWith('ana@gasdelsur.com');
      expect(sqlDe(consultas, CIERRE)[0][1]).toEqual([
        'alta-1',
        ALTA_ABANDONADA,
        'fb-9',
      ]);
      expect(firebase.deleteUser).toHaveBeenCalledWith('fb-9');

      // Una cuenta anterior al intento no es de esta alta.
      jest.clearAllMocks();
      consultas.length = 0;
      firebase.getUserByEmail.mockResolvedValue({
        uid: 'vieja',
        metadata: { creationTime: 'Fri, 04 Dec 2026 09:00:00 GMT' },
      });
      filas[CIERRE] = [[{ orphan_firebase_uid: null }], 1];
      expect(await servicio.limpiar(pendiente)).toBe('none');
      expect(sqlDe(consultas, CIERRE)[0][1]?.[2]).toBeNull();
      expect(firebase.deleteUser).not.toHaveBeenCalled();
    });

    it('sin cuenta en Firebase o sin correo, sólo lo cierra', async () => {
      filas[CIERRE] = [[{ orphan_firebase_uid: null }], 1];
      expect(
        await servicio.limpiar(
          alta({
            status: OnboardingRunStatus.PENDING,
            orphan_firebase_uid: null,
          }),
        ),
      ).toBe('none');
      expect(
        await servicio.limpiar(
          alta({
            status: OnboardingRunStatus.PENDING,
            orphan_firebase_uid: null,
            email: null,
          }),
        ),
      ).toBe('none');
      expect(firebase.getUserByEmail).toHaveBeenCalledTimes(1);
      expect(sqlDe(consultas, CIERRE)).toHaveLength(2);
      expect(firebase.deleteUser).not.toHaveBeenCalled();
    });

    it('si Firebase no contesta la búsqueda, el intento queda como estaba para la próxima corrida', async () => {
      firebase.getUserByEmail.mockRejectedValue(new Error('timeout'));
      await expect(
        servicio.limpiar(
          alta({
            status: OnboardingRunStatus.PENDING,
            orphan_firebase_uid: null,
          }),
        ),
      ).rejects.toThrow('timeout');
      expect(sqlDe(consultas, CIERRE)).toHaveLength(0);
    });
  });

  describe('barrer', () => {
    it('toma las fallidas con cuenta y las pending viejas, cada una con el cerrojo de su clave', async () => {
      filas['FROM "onboarding_run"'] = [
        alta(),
        alta({ onboarding_id: 'alta-2', idempotency_key: 'clave-2' }),
        alta({ onboarding_id: 'alta-3', idempotency_key: 'clave-3' }),
        alta({ onboarding_id: 'alta-4', idempotency_key: 'clave-4' }),
        alta({ onboarding_id: 'alta-5', idempotency_key: 'clave-5' }),
      ];
      let consultasDeVinculo = 0;
      ligadas = () => ++consultasDeVinculo === 2;
      firebase.deleteUser
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('sin red'))
        .mockRejectedValueOnce(new Error('sin red'))
        .mockRejectedValueOnce(new Error('sin red'));
      redis.withLock.mockImplementationOnce(
        async (_c: string, _m: number, fn: () => Promise<unknown>) => ({
          obtenido: true,
          valor: await fn(),
        }),
      );
      redis.withLock.mockImplementationOnce(
        async (_c: string, _m: number, fn: () => Promise<unknown>) => ({
          obtenido: true,
          valor: await fn(),
        }),
      );
      redis.withLock.mockImplementationOnce(
        async (_c: string, _m: number, fn: () => Promise<unknown>) => ({
          obtenido: true,
          valor: await fn(),
        }),
      );
      redis.withLock.mockResolvedValueOnce({ obtenido: false } as never);
      redis.withLock.mockRejectedValueOnce(new Error('redis caído'));

      expect(await servicio.barrer(20)).toEqual({
        reviewed: 5,
        deleted: 1,
        linked: 1,
        kept: 1,
        busy: 1,
        failed: 1,
      });
      const [lectura] = consultas;
      expect(lectura[0]).toContain(
        `("status" = 'failed' AND "orphan_firebase_uid" IS NOT NULL)`,
      );
      expect(lectura[0]).toContain(
        `("status" = 'pending' AND "updated_at" < now() - make_interval(mins => $1::int))`,
      );
      expect(lectura[1]).toEqual([20, LOTE_DE_LIMPIEZA]);
      expect(redis.withLock.mock.calls.map((c) => c[0])).toEqual([
        'onboarding:clave-1',
        'onboarding:clave-2',
        'onboarding:clave-3',
        'onboarding:clave-4',
        'onboarding:clave-5',
      ]);
    });

    it('sin altas para limpiar no hace nada (idempotente)', async () => {
      expect(await servicio.barrer(15)).toEqual({
        reviewed: 0,
        deleted: 0,
        linked: 0,
        kept: 0,
        busy: 0,
        failed: 0,
      });
      expect(redis.withLock).not.toHaveBeenCalled();
      expect(firebase.deleteUser).not.toHaveBeenCalled();
    });
  });
});

describe('OnboardingCleanupCron', () => {
  const limpieza = { barrer: jest.fn() };
  const redis = { withLock: jest.fn() };
  const config = { get: jest.fn() };
  const cron = new OnboardingCleanupCron(
    limpieza as never,
    redis as never,
    config as unknown as ConfigService,
  );
  const vacio = {
    reviewed: 0,
    deleted: 0,
    linked: 0,
    kept: 0,
    busy: 0,
    failed: 0,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    redis.withLock.mockImplementation(
      async (_c: string, _m: number, fn: () => Promise<unknown>) => ({
        obtenido: true,
        valor: await fn(),
      }),
    );
    config.get.mockImplementation(
      (_k: string, porDefecto: number) => porDefecto,
    );
  });

  it('corre con su cerrojo y el plazo por omisión; devuelve los contadores', async () => {
    limpieza.barrer.mockResolvedValue({ ...vacio, reviewed: 1, deleted: 1 });
    expect(await cron.limpiar()).toEqual({ ...vacio, reviewed: 1, deleted: 1 });
    expect(config.get).toHaveBeenCalledWith(
      'ONBOARDING_PENDING_STALE_MINUTES',
      ABANDONO_POR_DEFECTO_MIN,
    );
    expect(limpieza.barrer).toHaveBeenCalledWith(15);
    expect(redis.withLock).toHaveBeenCalledWith(
      'cron:onboarding-cleanup',
      OnboardingCleanupCron.CERROJO_TTL_MS,
      expect.any(Function),
    );
  });

  it('usa el plazo configurado', async () => {
    config.get.mockReturnValue(40);
    limpieza.barrer.mockResolvedValue(vacio);
    expect(await cron.limpiar()).toEqual(vacio);
    expect(limpieza.barrer).toHaveBeenCalledWith(40);
  });

  it('si otra instancia tiene el cerrojo, se saltea; si falla, no lanza', async () => {
    redis.withLock.mockResolvedValueOnce({ obtenido: false });
    expect(await cron.limpiar()).toBeUndefined();
    redis.withLock.mockRejectedValueOnce(new Error('redis caído'));
    expect(await cron.limpiar()).toBeUndefined();
    expect(limpieza.barrer).not.toHaveBeenCalled();
  });

  it('está en el catálogo de procesos', () => {
    expect(ProcessName.ONBOARDING_CLEANUP).toBe('onboarding_cleanup');
  });
});

/**
 * La carrera del hallazgo: otra transacción liga el uid a un usuario entre la
 * verificación de la limpieza y el borrado. Una base de mentira con el
 * `pg_advisory_xact_lock` de verdad (un candado por clave que se suelta al
 * terminar la transacción) y un vínculo que arranca justo cuando la limpieza
 * pregunta si el uid está ligado.
 */
describe('limpieza y vínculo del mismo uid a la vez', () => {
  const vinculados = new Set<string>();
  const candados = new Map<string, Promise<void>>();
  const marcas = new Map<string, string>();
  const redis = {
    get: (k: string) => Promise.resolve(marcas.get(k) ?? null),
    setex: (k: string, _s: number, v: string) => {
      marcas.set(k, v);
      return Promise.resolve();
    },
    del: (k: string) => {
      marcas.delete(k);
      return Promise.resolve();
    },
  };
  const tics = async (n = 10) => {
    for (let i = 0; i < n; i++) await new Promise(setImmediate);
  };
  let alPreguntarSiEstaLigada: (() => void) | null;

  const dataSource = {
    query: jest.fn(() => Promise.resolve([])),
    transaction: async <T>(cb: (m: unknown) => Promise<T>): Promise<T> => {
      const sueltas: Array<() => void> = [];
      const manager = {
        query: async (sql: string, p: unknown[] = []) => {
          if (sql.includes(LOCK)) {
            const clave = `firebase_uid:${String(p[0])}`;
            while (candados.has(clave)) await candados.get(clave);
            let soltar!: () => void;
            candados.set(
              clave,
              new Promise<void>((listo) => {
                soltar = () => {
                  candados.delete(clave);
                  listo();
                };
              }),
            );
            sueltas.push(soltar);
            return [];
          }
          if (sql.includes(LIGADA)) {
            // Lo que ve la consulta es el estado de ese momento; después el
            // vínculo tiene tiempo de meterse antes del borrado.
            const ligada = vinculados.has(String(p[0]));
            const vinculo = alPreguntarSiEstaLigada;
            alPreguntarSiEstaLigada = null;
            vinculo?.();
            await tics();
            return ligada ? [{}] : [];
          }
          return [];
        },
      };
      try {
        return await cb(manager);
      } finally {
        sueltas.forEach((soltar) => soltar());
      }
    },
  };
  const firebase = {
    deleteUser: jest.fn(() => Promise.resolve()),
    getUserByEmail: jest.fn(),
  };
  const servicio = new OnboardingCleanupService(
    dataSource as unknown as DataSource,
    firebase as never,
    redis as never,
  );

  /** Lo que hacen `crearEnTransaccion` y `vincularFirebaseUid` con el uid. */
  const vincular = (uid: string) =>
    dataSource.transaction(async (manager) => {
      await asegurarUidVinculable(manager as EntityManager, redis, uid);
      vinculados.add(uid);
    });

  beforeEach(() => {
    vinculados.clear();
    candados.clear();
    marcas.clear();
    firebase.deleteUser.mockClear();
    alPreguntarSiEstaLigada = null;
  });

  it('el vínculo que llega entre la verificación y el borrado espera el lock y falla limpio: ningún usuario queda con la cuenta borrada', async () => {
    let vinculo: Promise<unknown> | undefined;
    alPreguntarSiEstaLigada = () => {
      vinculo = vincular('fb-1').then(
        () => 'vinculado',
        (error: unknown) => error,
      );
    };

    expect(await servicio.limpiar(alta())).toBe('deleted');
    const resultado = await vinculo;

    expect(firebase.deleteUser).toHaveBeenCalledWith('fb-1');
    expect(resultado).toBeInstanceOf(ConflictException);
    expect((resultado as ConflictException).getResponse()).toMatchObject({
      code: 'FIREBASE_ACCOUNT_DELETED',
    });
    expect(vinculados.has('fb-1')).toBe(false);
  });

  it('si el vínculo toma el lock primero, la limpieza lo ve ligado y no borra', async () => {
    let soltarVinculo!: () => void;
    const vinculoEnCurso = dataSource.transaction(async (manager) => {
      await asegurarUidVinculable(manager as EntityManager, redis, 'fb-1');
      await new Promise<void>((listo) => (soltarVinculo = listo));
      vinculados.add('fb-1');
    });
    await tics();
    const limpieza = servicio.limpiar(alta());
    await tics();
    expect(firebase.deleteUser).not.toHaveBeenCalled();
    soltarVinculo();
    await vinculoEnCurso;

    expect(await limpieza).toBe('linked');
    expect(firebase.deleteUser).not.toHaveBeenCalled();
    expect(marcas.size).toBe(0);
  });

  it('un uid sin carrera se vincula normalmente', async () => {
    await vincular('fb-2');
    expect(vinculados.has('fb-2')).toBe(true);
  });
});
