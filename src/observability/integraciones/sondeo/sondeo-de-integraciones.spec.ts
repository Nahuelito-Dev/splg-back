import { BadRequestException } from '@nestjs/common';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { DataSource } from 'typeorm';
import { EVENTO_NOTIFICAR_ADMIN } from '../../../common/events/notificar-admin.event';
import { ResendEmailTransport } from '../../../email/infrastructure/resend-email.transport';
import { EmailTransportPort } from '../../../email/ports/email-transport.port';
import type { RedisService } from '../../../redis/redis.service';
import { OsrmTableMatrixAdapter } from '../../../routes/osrm-table.adapter';
import { S3Service } from '../../../s3/s3.service';
import { crearObservadaDePrueba } from '../testing/observada-de-prueba';
import type { IntegracionesConfiguradas } from '../configuracion-de-integraciones';
import {
  CODIGOS_DEL_SONDEO,
  FALLAS_PARA_AVISAR,
  PLAZO_DEL_SONDEO_MS,
  SondeoDeIntegraciones,
  conPlazo,
} from './sondeo-de-integraciones';

/** Redis en memoria con lo que usa el sondeo. */
class RedisDePrueba {
  readonly valores = new Map<string, string>();
  caido = false;

  private revisar(): void {
    if (this.caido) throw new Error('Redis caído');
  }
  get(clave: string): Promise<string | null> {
    this.revisar();
    return Promise.resolve(this.valores.get(clave) ?? null);
  }
  del(clave: string): Promise<void> {
    this.revisar();
    this.valores.delete(clave);
    return Promise.resolve();
  }
  incrWithExpire(clave: string): Promise<number> {
    this.revisar();
    const n = Number(this.valores.get(clave) ?? '0') + 1;
    this.valores.set(clave, String(n));
    return Promise.resolve(n);
  }
  setexSiNoExiste(
    clave: string,
    _ttl: number,
    valor: string,
  ): Promise<boolean> {
    this.revisar();
    if (this.valores.has(clave)) return Promise.resolve(false);
    this.valores.set(clave, valor);
    return Promise.resolve(true);
  }
  /** Cada vez que se fijó una clave con su vigencia (para ver que una caída se renueva). */
  readonly renovaciones: string[] = [];
  setex(clave: string, _ttl: number, valor: string): Promise<void> {
    this.revisar();
    this.renovaciones.push(clave);
    this.valores.set(clave, valor);
    return Promise.resolve();
  }
  setIfAbsent(clave: string): Promise<boolean> {
    return this.setexSiNoExiste(clave, 0, '1');
  }
  ping(): Promise<boolean> {
    return Promise.resolve(!this.caido);
  }
}

interface Aviso {
  kind: string;
  title: string;
  body: string;
  link: { entity: string; id: string } | null;
  dedupeKey: string;
  distributorId: string | null;
}

function armar(opciones: { adaptadores?: Map<unknown, unknown> } = {}) {
  const redis = new RedisDePrueba();
  const avisos: Aviso[] = [];
  const events = {
    emit: (_nombre: string, e: Aviso) => {
      avisos.push(e);
      return true;
    },
  } as unknown as EventEmitter2;
  const consultas: string[] = [];
  const db = {
    query: (sql: string) => {
      consultas.push(sql);
      return Promise.resolve([]);
    },
  } as unknown as DataSource;
  const adaptadores = opciones.adaptadores ?? new Map<unknown, unknown>();
  const configuradas = {
    estaConfigurada: jest.fn(() => Promise.resolve(true)),
    buscar: (token: unknown): unknown => adaptadores.get(token) ?? null,
  } as unknown as IntegracionesConfiguradas;
  const observada = crearObservadaDePrueba();
  const sondeo = new SondeoDeIntegraciones(
    observada.obs,
    configuradas,
    redis as unknown as RedisService,
    events,
    db,
  );
  return {
    sondeo,
    redis,
    avisos,
    observada,
    configuradas,
    consultas,
    adaptadores,
  };
}

/** La excepción HTTP que lanza `fn` (falla el test si no lanza ninguna). */
function capturar(fn: () => void): BadRequestException {
  try {
    fn();
  } catch (e) {
    return e as BadRequestException;
  }
  throw new Error('No lanzó ninguna excepción');
}

const s3 = (probe: jest.Mock) => ({ probe }) as unknown as S3Service;

describe('SondeoDeIntegraciones', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('un sondeo bueno cuenta como llamada `probe` y no avisa nada', async () => {
    const probe = jest.fn().mockResolvedValue(undefined);
    const t = armar({ adaptadores: new Map([[S3Service, s3(probe)]]) });
    const r = await t.sondeo.sondear('s3');
    expect(r).toMatchObject({
      integration: 's3',
      configured: true,
      ok: true,
      error: null,
    });
    expect(probe).toHaveBeenCalledWith(PLAZO_DEL_SONDEO_MS);
    expect(await t.observada.llamadas()).toEqual([
      expect.objectContaining({
        integration: 's3',
        operation: 'probe',
        calls: 1,
        errors: 0,
      }),
    ]);
    expect(t.avisos).toEqual([]);
  });

  it('el aviso de caída sale a la SEGUNDA falla seguida y una sola vez por caída', async () => {
    const probe = jest
      .fn()
      .mockRejectedValue(new Error('HTTP 503 access_token=APP_USR-secreto'));
    const t = armar({ adaptadores: new Map([[S3Service, s3(probe)]]) });
    expect(FALLAS_PARA_AVISAR).toBe(2);

    await t.sondeo.sondear('s3');
    expect(t.avisos).toEqual([]);

    const segunda = await t.sondeo.sondear('s3');
    expect(segunda.ok).toBe(false);
    expect(segunda.error).not.toContain('APP_USR-secreto');
    expect(t.avisos).toHaveLength(1);
    expect(t.avisos[0]).toMatchObject({
      kind: 'integration_down',
      distributorId: null,
      link: { entity: 'integration', id: 's3' },
    });
    expect(t.avisos[0].dedupeKey).toMatch(/^integration-down:s3:\d+$/);
    expect(t.avisos[0].body).not.toContain('APP_USR-secreto');

    await t.sondeo.sondear('s3');
    await t.sondeo.sondear('s3');
    expect(t.avisos).toHaveLength(1);
  });

  it('mientras sigue caída renueva la vigencia de la caída (no la toma por una nueva a los 14 días) y no vuelve a avisar', async () => {
    const probe = jest.fn().mockRejectedValue(new Error('HTTP 503'));
    const t = armar({ adaptadores: new Map([[S3Service, s3(probe)]]) });
    await t.sondeo.sondear('s3');
    await t.sondeo.sondear('s3');
    const desde = t.redis.valores.get('integration-probe:caida:s3');
    expect(t.redis.renovaciones).toEqual([]);

    await t.sondeo.sondear('s3');
    await t.sondeo.sondear('s3');
    expect(t.redis.renovaciones).toEqual([
      'integration-probe:caida:s3',
      'integration-probe:caida:s3',
    ]);
    expect(t.redis.valores.get('integration-probe:caida:s3')).toBe(desde);
    expect(t.avisos).toHaveLength(1);
  });

  it('la falla se guarda como evento probe_failed (no como call_failed)', async () => {
    const probe = jest.fn().mockRejectedValue(new Error('HTTP 503'));
    const t = armar({ adaptadores: new Map([[S3Service, s3(probe)]]) });
    await t.sondeo.sondear('s3');
    await new Promise((r) => setImmediate(r));
    expect(t.observada.eventos()).toEqual([
      expect.objectContaining({
        integration: 's3',
        operation: 'probe',
        kind: 'probe_failed',
        outcome: 'error',
      }),
    ]);
  });

  it('una sola falla entre dos buenas no avisa: la racha se corta y deja probe_recovered', async () => {
    const probe = jest
      .fn()
      .mockRejectedValueOnce(new Error('HTTP 503'))
      .mockResolvedValue(undefined);
    const t = armar({ adaptadores: new Map([[S3Service, s3(probe)]]) });
    await t.sondeo.sondear('s3');
    await t.sondeo.sondear('s3');
    await t.sondeo.sondear('s3');
    expect(t.avisos).toEqual([]);
    expect(t.redis.valores.has('integration-probe:fallas:s3')).toBe(false);
    await new Promise((r) => setImmediate(r));
    expect(t.observada.eventos().map((e) => e.kind)).toEqual([
      'probe_failed',
      'probe_recovered',
    ]);
  });

  it('al volver avisa integration_recovered con la clave de esa caída, y una nueva caída avisa de nuevo', async () => {
    const probe = jest.fn().mockRejectedValue(new Error('HTTP 503'));
    const t = armar({ adaptadores: new Map([[S3Service, s3(probe)]]) });
    await t.sondeo.sondear('s3');
    await t.sondeo.sondear('s3');
    const caida = t.avisos[0];
    probe.mockResolvedValue(undefined);
    await t.sondeo.sondear('s3');
    expect(t.avisos).toHaveLength(2);
    expect(t.avisos[1]).toMatchObject({
      kind: 'integration_recovered',
      link: { entity: 'integration', id: 's3' },
    });
    expect(t.avisos[1].dedupeKey).toBe(
      caida.dedupeKey.replace('integration-down', 'integration-recovered'),
    );
    // Un sondeo bueno más no repite el aviso de recuperación.
    await t.sondeo.sondear('s3');
    expect(t.avisos).toHaveLength(2);

    probe.mockRejectedValue(new Error('HTTP 503'));
    await t.sondeo.sondear('s3');
    await t.sondeo.sondear('s3');
    expect(t.avisos.map((a) => a.kind)).toEqual([
      'integration_down',
      'integration_recovered',
      'integration_down',
    ]);
  });

  it('cada integración lleva su propia racha', async () => {
    const t = armar({
      adaptadores: new Map([
        [S3Service, s3(jest.fn().mockRejectedValue(new Error('HTTP 503')))],
      ]),
    });
    await t.sondeo.sondear('s3');
    await t.sondeo.sondear('postgres');
    await t.sondeo.sondear('s3');
    expect(t.avisos.map((a) => a.link?.id)).toEqual(['s3']);
  });

  it('un sondeo colgado vence a los 5 s con un plazo (`timeout`) y no frena a quien espera', async () => {
    jest.useFakeTimers();
    const probe = jest.fn(() => new Promise<void>(() => undefined));
    const t = armar({
      adaptadores: new Map([[S3Service, s3(probe as unknown as jest.Mock)]]),
    });
    const pendiente = t.sondeo.sondear('s3');
    await jest.advanceTimersByTimeAsync(PLAZO_DEL_SONDEO_MS + 1);
    const r = await pendiente;
    expect(r.ok).toBe(false);
    expect(r.error).toContain('Sin respuesta');
    jest.useRealTimers();
    const llamadas = await t.observada.llamadas();
    expect(llamadas[0]).toMatchObject({
      operation: 'probe',
      timeouts: 1,
      errors: 0,
    });
  });

  it('sin configuración no se llama a nadie ni se cuenta nada', async () => {
    const probe = jest.fn();
    const t = armar({ adaptadores: new Map([[S3Service, s3(probe)]]) });
    (t.configuradas.estaConfigurada as jest.Mock).mockResolvedValue(false);
    const r = await t.sondeo.sondear('s3');
    expect(r).toMatchObject({ configured: false, ok: false, durationMs: null });
    expect(probe).not.toHaveBeenCalled();
    expect(await t.observada.llamadas()).toEqual([]);
    expect(t.redis.valores.size).toBe(0);
  });

  it('un adaptador que no está cargado no es sondeable (sin sondeo, sin avisos)', async () => {
    const t = armar();
    for (const i of ['s3', 'osrm', 'resend', 'mercadopago'] as const) {
      expect(await t.sondeo.sondear(i)).toMatchObject({ configured: false });
    }
    expect(t.avisos).toEqual([]);
  });

  it('Resend sólo se sondea si el transporte es el real (el falso no)', async () => {
    const real = Object.create(
      ResendEmailTransport.prototype,
    ) as ResendEmailTransport;
    const probe = jest.fn().mockResolvedValue(undefined);
    real.probe = probe;
    const t = armar({ adaptadores: new Map([[EmailTransportPort, real]]) });
    expect((await t.sondeo.sondear('resend')).ok).toBe(true);
    expect(probe).toHaveBeenCalledWith(PLAZO_DEL_SONDEO_MS);

    const falso = armar({
      adaptadores: new Map([[EmailTransportPort, { probe }]]),
    });
    expect((await falso.sondeo.sondear('resend')).configured).toBe(false);
  });

  it('OSRM se sondea con su adaptador', async () => {
    const probe = jest.fn().mockResolvedValue(undefined);
    const t = armar({
      adaptadores: new Map([[OsrmTableMatrixAdapter, { probe }]]),
    });
    expect((await t.sondeo.sondear('osrm')).ok).toBe(true);
    expect(probe).toHaveBeenCalledWith(PLAZO_DEL_SONDEO_MS);
  });

  it('Postgres y Redis se sondean con sus chequeos; Redis caído es falla', async () => {
    const t = armar();
    expect((await t.sondeo.sondear('postgres')).ok).toBe(true);
    expect(t.consultas).toEqual(['SELECT 1']);
    expect((await t.sondeo.sondear('redis')).ok).toBe(true);
    t.redis.caido = true;
    // Con Redis caído tampoco se puede llevar la racha: se loguea y no se avisa.
    const r = await t.sondeo.sondear('redis');
    expect(r).toMatchObject({
      ok: false,
      error: expect.stringContaining('Redis') as unknown,
    });
    expect(t.avisos).toEqual([]);
  });

  it('Mercado Pago, Firebase y el lector no tienen sondeo propio', () => {
    const t = armar();
    expect(() => t.sondeo.exigirSondeable('s3')).not.toThrow();
    for (const i of [
      'mercadopago',
      'firebase_auth',
      'fcm',
      'document_reader',
    ] as const) {
      expect(() => t.sondeo.exigirSondeable(i)).toThrow(BadRequestException);
    }
    const falla = capturar(() => t.sondeo.exigirSondeable('mercadopago'));
    expect(falla.getResponse()).toMatchObject({
      code: CODIGOS_DEL_SONDEO.INTEGRATION_NOT_PROBEABLE,
      statusCode: 400,
    });
  });

  it('el sondeo manual: uno por minuto y por integración, con 429 y su código', async () => {
    const t = armar();
    await t.sondeo.reservarSondeoManual('s3');
    await expect(t.sondeo.reservarSondeoManual('s3')).rejects.toMatchObject({
      status: 429,
      response: expect.objectContaining({
        code: CODIGOS_DEL_SONDEO.INTEGRATION_PROBE_COOLDOWN,
      }) as unknown,
    });
    await expect(
      t.sondeo.reservarSondeoManual('osrm'),
    ).resolves.toBeUndefined();
  });

  describe('integraciones sólo pasivas', () => {
    it('caída tras dos evaluaciones seguidas en down y recuperación al salir', async () => {
      const t = armar();
      await t.sondeo.evaluarPasiva('mercadopago', true, 'HTTP 503');
      expect(t.avisos).toEqual([]);
      await t.sondeo.evaluarPasiva('mercadopago', true, 'HTTP 503');
      await t.sondeo.evaluarPasiva('mercadopago', true, 'HTTP 503');
      expect(t.avisos.map((a) => a.kind)).toEqual(['integration_down']);
      expect(t.avisos[0].body).toContain('HTTP 503');
      await t.sondeo.evaluarPasiva('mercadopago', false, null);
      expect(t.avisos.map((a) => a.kind)).toEqual([
        'integration_down',
        'integration_recovered',
      ]);
      // Sin operación `probe`, la vuelta de una pasiva no deja evento.
      await new Promise((r) => setImmediate(r));
      expect(t.observada.eventos()).toEqual([]);
    });

    it('sin caída no hace nada ni guarda racha', async () => {
      const t = armar();
      await t.sondeo.evaluarPasiva('fcm', false, null);
      expect(t.avisos).toEqual([]);
      expect(t.redis.valores.size).toBe(0);
    });
  });

  it('los avisos van a la bandeja de la plataforma por el evento de siempre', async () => {
    const emitidos: string[] = [];
    const t = armar();
    const sondeo = new SondeoDeIntegraciones(
      t.observada.obs,
      t.configuradas,
      t.redis as unknown as RedisService,
      {
        emit: (nombre: string) => {
          emitidos.push(nombre);
          return true;
        },
      } as unknown as EventEmitter2,
      {} as DataSource,
    );
    await sondeo.evaluarPasiva('fcm', true, null);
    await sondeo.evaluarPasiva('fcm', true, null);
    expect(emitidos).toEqual([EVENTO_NOTIFICAR_ADMIN]);
  });
});

describe('conPlazo', () => {
  it('devuelve lo que devuelve la función si llega a tiempo', async () => {
    await expect(conPlazo(() => Promise.resolve(7), 1000)).resolves.toBe(7);
  });

  it('propaga el error de la función', async () => {
    await expect(
      conPlazo(() => Promise.reject(new Error('boom')), 1000),
    ).rejects.toThrow('boom');
  });
});
