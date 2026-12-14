import type { DataSource } from 'typeorm';
import { ContextoDeTraza } from '../../common/traza/contexto-de-traza';
import {
  COLUMNAS_DEL_BALDE,
  extractoDeRespuesta,
  IntegracionObservada,
  indiceDeDemora,
  TOPE_DE_WEBHOOKS_OK_POR_MINUTO,
  VIGENCIA_DE_UN_BALDE_MS,
  VUELCO_CADA_MS,
} from './integracion-observada';
import { SIN_EMPRESA, TOPE_DE_EVENTOS_POR_MINUTO } from './integraciones';

const A = '11111111-1111-4111-8111-111111111111';

class Sujeto extends IntegracionObservada {
  reloj = Date.UTC(2026, 11, 12, 15, 0, 10);
  protected override ahora(): number {
    return this.reloj;
  }
}

interface Consulta {
  sql: string;
  valores: unknown[];
}

function armar(falla = false) {
  const consultas: Consulta[] = [];
  const db = {
    query: jest.fn((sql: string, valores: unknown[]) => {
      consultas.push({ sql, valores });
      return falla
        ? Promise.reject(new Error('base caída'))
        : Promise.resolve();
    }),
  };
  const s = new Sujeto(db as unknown as DataSource);
  const eventos = () =>
    consultas.filter((c) => c.sql.includes('"integration_event"'));
  const baldes = () =>
    consultas.filter((c) => c.sql.includes('"integration_call_minute"'));
  return { s, db, consultas, eventos, baldes };
}

/** Deja correr los `.catch` y los `finally` encolados. */
const turno = (): Promise<void> => new Promise((r) => setImmediate(r));

describe('IntegracionObservada.observar', () => {
  it('devuelve exactamente lo que devuelve la función', async () => {
    const { s } = armar();
    const valor = { id: 1 };
    await expect(
      s.observar('s3', 'put', null, () => Promise.resolve(valor)),
    ).resolves.toBe(valor);
  });

  it('lanza exactamente el mismo error, sin envolverlo', async () => {
    const { s } = armar();
    const error = new Error('boom');
    await expect(
      s.observar('s3', 'put', null, () => Promise.reject(error)),
    ).rejects.toBe(error);
  });

  it('un fallo al registrar nunca llega al llamador', async () => {
    const { s, db } = armar(true);
    const error = new Error('falló la llamada');
    await expect(
      s.observar('s3', 'put', null, () => Promise.reject(error)),
    ).rejects.toBe(error);
    await expect(
      s.observar('s3', 'put', null, () => Promise.resolve(7)),
    ).resolves.toBe(7);
    await turno();
    expect(db.query).toHaveBeenCalled();
  });

  it('un clasificador que explota tampoco rompe la llamada', async () => {
    const { s } = armar();
    const error = new Error('x');
    await expect(
      s.observar('s3', 'put', null, () => Promise.reject(error), {
        clasificarError: () => {
          throw new Error('clasificador roto');
        },
      }),
    ).rejects.toBe(error);
    await expect(
      s.observar('s3', 'put', null, () => Promise.resolve(1), {
        clasificarResultado: () => {
          throw new Error('clasificador roto');
        },
      }),
    ).resolves.toBe(1);
  });

  it('una operación fuera del vocabulario no se registra ni rompe', async () => {
    const { s, eventos } = armar();
    await expect(
      s.observar('s3', 'inventada', null, () => Promise.resolve(1)),
    ).resolves.toBe(1);
    await expect(
      s.observar('s3', 'inventada', null, () => Promise.reject(new Error('x'))),
    ).rejects.toThrow('x');
    expect(s.baldesPendientes()).toBe(0);
    expect(eventos()).toHaveLength(0);
  });
});

describe('IntegracionObservada: clasificación', () => {
  async function unaFalla(
    error: unknown,
    opciones: Parameters<Sujeto['observar']>[4] = {},
  ) {
    const t = armar();
    await t.s
      .observar(
        'mercadopago',
        'payment_get',
        A,
        () => Promise.reject(error as Error),
        opciones,
      )
      .catch(() => undefined);
    await t.s.volcar();
    return t;
  }
  const fila = (t: ReturnType<typeof armar>) => t.baldes()[0].valores;
  // calls, errors, timeouts, fallbacks, rejected
  const contadores = (t: ReturnType<typeof armar>) => fila(t).slice(4, 9);

  it('un error común cuenta como error y deja un evento call_failed', async () => {
    const t = await unaFalla(new Error('boom'));
    expect(contadores(t)).toEqual([1, 1, 0, 0, 0]);
    expect(t.eventos()[0].valores.slice(2, 3)).toEqual(['call_failed']);
    expect(t.eventos()[0].valores[5]).toBe('error');
  });

  it('un plazo vencido cuenta como timeout', async () => {
    const t = await unaFalla(
      Object.assign(new Error('The operation timed out'), {
        name: 'TimeoutError',
      }),
    );
    expect(contadores(t)).toEqual([1, 0, 1, 0, 0]);
    expect(t.eventos()[0].valores[5]).toBe('timeout');
  });

  it('un 401 cuenta como credencial rechazada, con su evento', async () => {
    const t = await unaFalla(
      Object.assign(new Error('unauthorized'), { status: 401 }),
    );
    expect(contadores(t)).toEqual([1, 0, 0, 0, 1]);
    expect(t.eventos()[0].valores[2]).toBe('credential_rejected');
    expect(t.eventos()[0].valores[6]).toBe(401);
  });

  it('un rechazo de negocio cuenta como llamada correcta y no deja evento', async () => {
    const t = await unaFalla(
      Object.assign(new Error('cc_rejected_insufficient_amount'), {
        status: 400,
      }),
      { clasificarError: () => 'business' },
    );
    expect(contadores(t)).toEqual([1, 0, 0, 0, 0]);
    expect(t.eventos()).toHaveLength(0);
  });

  it('el adaptador puede clasificar a su manera un 4xx que es respuesta válida', async () => {
    const t = armar();
    await t.s
      .observar(
        's3',
        'get',
        null,
        () =>
          Promise.reject(Object.assign(new Error('NotFound'), { status: 404 })),
        {
          clasificarError: (e) =>
            (e as { status: number }).status === 404 ? 'business' : 'error',
        },
      )
      .catch(() => undefined);
    await t.s.volcar();
    expect(contadores(t)).toEqual([1, 0, 0, 0, 0]);
  });

  it('un resultado que es el plan B cuenta como fallback y deja un evento', async () => {
    const t = armar();
    await t.s.observar('osrm', 'route', null, () => Promise.resolve('recta'), {
      clasificarResultado: (v) => (v === 'recta' ? 'fallback' : 'ok'),
    });
    await t.s.volcar();
    expect(contadores(t)).toEqual([1, 0, 0, 1, 0]);
    expect(t.eventos()[0].valores[2]).toBe('fallback');
  });

  it('una llamada correcta no deja evento', async () => {
    const t = armar();
    await t.s.observar('osrm', 'route', null, () => Promise.resolve(1));
    await t.s.volcar();
    expect(contadores(t)).toEqual([1, 0, 0, 0, 0]);
    expect(t.eventos()).toHaveLength(0);
  });
});

describe('IntegracionObservada: baldes', () => {
  it('suma en un balde por integración, operación, empresa y minuto', async () => {
    const t = armar();
    for (const ms of [50, 200, 900, 2000, 5000]) {
      t.s.reloj += 0;
      await t.s.observar('s3', 'put', A, () => {
        t.s.reloj += ms;
        return Promise.resolve(1);
      });
    }
    t.s.reloj = Date.UTC(2026, 11, 12, 15, 0, 10);
    await t.s.observar('s3', 'put', A, () => Promise.resolve(1));
    expect(t.s.baldesPendientes()).toBeGreaterThanOrEqual(1);
    await t.s.volcar();
    expect(t.s.baldesPendientes()).toBe(0);
    const filas = t.baldes()[0].valores;
    expect(filas.slice(0, 3)).toEqual(['s3', 'put', A]);
  });

  it('mide la demora en el histograma y el máximo', async () => {
    const t = armar();
    const inicio = t.s.reloj;
    for (const ms of [50, 200, 900, 2000, 5000]) {
      await t.s.observar('s3', 'put', null, () => {
        t.s.reloj += ms;
        return Promise.resolve(1);
      });
      t.s.reloj = inicio;
    }
    await t.s.volcar();
    const v = t.baldes()[0].valores;
    // calls, errors, timeouts, fallbacks, rejected, sum_ms, max_ms, 5 baldes
    expect(v[4]).toBe(5);
    expect(v[9]).toBe(50 + 200 + 900 + 2000 + 5000);
    expect(v[10]).toBe(5000);
    expect(v.slice(11, 16)).toEqual([1, 1, 1, 1, 1]);
    expect(v[2]).toBe(SIN_EMPRESA);
  });

  it('separa por empresa y por minuto', async () => {
    const t = armar();
    await t.s.observar('s3', 'put', A, () => Promise.resolve(1));
    await t.s.observar('s3', 'put', null, () => Promise.resolve(1));
    t.s.reloj += 60_000;
    await t.s.observar('s3', 'put', A, () => Promise.resolve(1));
    expect(t.s.baldesPendientes()).toBe(3);
  });

  it('una empresa que no es un uuid cuenta como de la plataforma (no rompe el volcado)', async () => {
    const t = armar();
    await t.s.observar('s3', 'put', "x'; DROP TABLE y;--", () =>
      Promise.resolve(1),
    );
    await t.s.volcar();
    expect(t.baldes()[0].valores[2]).toBe(SIN_EMPRESA);
  });

  it('vuelca con INSERT … ON CONFLICT DO UPDATE sumando', async () => {
    const t = armar();
    await t.s.observar('s3', 'put', null, () => Promise.resolve(1));
    await t.s.volcar();
    const sql = t.baldes()[0].sql;
    expect(sql).toContain(
      'ON CONFLICT ("integration", "operation", "distributor_key", "bucket") DO UPDATE',
    );
    expect(sql).toContain('"calls" = t."calls" + EXCLUDED."calls"');
    expect(sql).toContain('GREATEST(t."max_ms", EXCLUDED."max_ms")');
  });

  it('cada fila del INSERT lleva tantos placeholders como valores y como columnas', async () => {
    const t = armar();
    await t.s.observar('s3', 'put', null, () => Promise.resolve(1));
    await t.s.observar('s3', 'get', A, () => Promise.resolve(1));
    await t.s.volcar();
    const { sql, valores } = t.baldes()[0];
    const columnas = /\(("integration"[^)]*)\)\s+VALUES/.exec(sql)?.[1] ?? '';
    const porFila = columnas.split(',').length;
    const placeholders = [...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
    expect(porFila).toBe(COLUMNAS_DEL_BALDE);
    expect(valores).toHaveLength(2 * COLUMNAS_DEL_BALDE);
    expect(Math.max(...placeholders)).toBe(valores.length);
    expect(new Set(placeholders).size).toBe(valores.length);
  });

  it('sin nada que volcar no toca la base', async () => {
    const t = armar();
    await t.s.volcar();
    expect(t.db.query).not.toHaveBeenCalled();
  });

  it('si la base falla, conserva los baldes para el próximo intento y los suma', async () => {
    const t = armar(true);
    await t.s.observar('s3', 'put', null, () => Promise.resolve(1));
    await t.s.volcar();
    expect(t.s.baldesPendientes()).toBe(1);
    await t.s.observar('s3', 'put', null, () => Promise.resolve(1));
    await t.s.volcar();
    expect(t.s.baldesPendientes()).toBe(1);
    const ultimo = t.baldes().at(-1)?.valores;
    expect(ultimo?.[4]).toBe(2);
  });

  it('si falla un lote posterior, sólo vuelven a la memoria ese y los siguientes', async () => {
    const t = armar();
    let lotes = 0;
    t.db.query.mockImplementation((sql: string, valores: unknown[]) => {
      t.consultas.push({ sql, valores });
      if (!sql.includes('"integration_call_minute"')) return Promise.resolve();
      lotes += 1;
      return lotes === 2
        ? Promise.reject(new Error('base caída'))
        : Promise.resolve();
    });
    // 201 baldes (una empresa distinta cada uno): un lote de 200 y otro de 1.
    for (let i = 0; i < 201; i += 1) {
      const empresa = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      await t.s.observar('s3', 'put', empresa, () => Promise.resolve(1));
    }
    await t.s.volcar();
    expect(lotes).toBe(2);
    expect(t.s.baldesPendientes()).toBe(1);
  });

  it('un balde que no se pudo volcar en 15 minutos se descarta', async () => {
    const t = armar(true);
    await t.s.observar('s3', 'put', null, () => Promise.resolve(1));
    t.s.reloj += VIGENCIA_DE_UN_BALDE_MS + 120_000;
    await t.s.volcar();
    expect(t.s.baldesPendientes()).toBe(0);
  });

  it('suma al balde abierto mientras tanto cuando devuelve los que no pudo volcar', async () => {
    const t = armar();
    const caer: { ahora?: () => void } = {};
    t.db.query.mockImplementationOnce(
      () =>
        new Promise((_, rechazar) => {
          caer.ahora = () => rechazar(new Error('base caída'));
        }),
    );
    await t.s.observar('s3', 'put', null, () => Promise.resolve(1));
    const volcado = t.s.volcar();
    await t.s.observar('s3', 'put', null, () => {
      t.s.reloj += 0;
      return Promise.resolve(1);
    });
    caer.ahora?.();
    await volcado;
    expect(t.s.baldesPendientes()).toBe(1);
    await t.s.volcar();
    expect(t.baldes().at(-1)?.valores[4]).toBe(2);
  });

  it('dos volcados a la vez comparten el mismo', async () => {
    const t = armar();
    await t.s.observar('s3', 'put', null, () => Promise.resolve(1));
    const uno = t.s.volcar();
    expect(t.s.volcar()).toBe(uno);
    await uno;
    expect(t.baldes()).toHaveLength(1);
  });

  it('vuelca en lotes cuando hay muchas filas', async () => {
    const t = armar();
    for (let i = 0; i < 450; i += 1) {
      const empresa = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      await t.s.observar('s3', 'put', empresa, () => Promise.resolve(1));
    }
    await t.s.volcar();
    expect(t.baldes()).toHaveLength(3);
  });

  it('vuelca cada minuto y al apagar, y deja de hacerlo al destruir el módulo', async () => {
    jest.useFakeTimers();
    try {
      const t = armar();
      t.s.onModuleInit();
      await t.s.observar('s3', 'put', null, () => Promise.resolve(1));
      await jest.advanceTimersByTimeAsync(VUELCO_CADA_MS);
      expect(t.baldes()).toHaveLength(1);
      await t.s.observar('s3', 'put', null, () => Promise.resolve(1));
      await t.s.onApplicationShutdown();
      expect(t.baldes()).toHaveLength(2);
      t.s.onModuleDestroy();
      t.s.onModuleDestroy();
      await t.s.observar('s3', 'put', null, () => Promise.resolve(1));
      await jest.advanceTimersByTimeAsync(VUELCO_CADA_MS * 2);
      expect(t.baldes()).toHaveLength(2);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('IntegracionObservada: eventos', () => {
  const falla = (t: ReturnType<typeof armar>, op = 'put') =>
    t.s
      .observar('s3', op, A, () => Promise.reject(new Error('boom')))
      .catch(() => undefined);

  it('tope por integración, operación y minuto: una caída no llena la tabla', async () => {
    const t = armar();
    for (let i = 0; i < TOPE_DE_EVENTOS_POR_MINUTO + 20; i += 1) await falla(t);
    await falla(t, 'delete');
    await t.s.volcar();
    const por = (op: string) =>
      t.eventos().filter((e) => e.valores[1] === op).length;
    expect(por('put')).toBe(TOPE_DE_EVENTOS_POR_MINUTO);
    expect(por('delete')).toBe(1);
    // Las llamadas sí cuentan todas en el balde.
    expect(t.baldes()[0].valores[4]).toBeGreaterThanOrEqual(
      TOPE_DE_EVENTOS_POR_MINUTO + 20,
    );
  });

  it('el minuto siguiente vuelve a tener lugar', async () => {
    const t = armar();
    for (let i = 0; i < TOPE_DE_EVENTOS_POR_MINUTO + 2; i += 1) await falla(t);
    t.s.reloj += 60_000;
    await t.s.volcar();
    await falla(t);
    expect(t.eventos()).toHaveLength(TOPE_DE_EVENTOS_POR_MINUTO + 1);
  });

  it('los webhooks sin falla tienen su propio tope, más alto', () => {
    const t = armar();
    for (let i = 0; i < TOPE_DE_WEBHOOKS_OK_POR_MINUTO + 10; i += 1) {
      t.s.registrarEvento({
        integration: 'mercadopago',
        operation: 'webhook_in',
        kind: 'webhook_received',
        outcome: 'ok',
        distributorId: A,
      });
    }
    expect(t.eventos()).toHaveLength(TOPE_DE_WEBHOOKS_OK_POR_MINUTO);
    t.s.registrarEvento({
      integration: 'mercadopago',
      operation: 'webhook_in',
      kind: 'webhook_received',
      outcome: 'invalid_signature',
      linked: false,
    });
    expect(t.eventos()).toHaveLength(TOPE_DE_WEBHOOKS_OK_POR_MINUTO + 1);
  });

  it('un fallo al guardar el evento no llega a nadie', async () => {
    const t = armar(true);
    t.s.registrarEvento({
      integration: 'osrm',
      operation: 'probe',
      kind: 'probe_failed',
      outcome: 'error',
    });
    await turno();
    expect(t.db.query).toHaveBeenCalledTimes(1);
  });

  it('guarda la traza en curso y la referencia sólo si es válida', () => {
    const t = armar();
    ContextoDeTraza.abrir({ traceId: 'traza-123', origen: 'http' }, () => {
      t.s.registrarEvento({
        integration: 'mercadopago',
        operation: 'webhook_in',
        kind: 'webhook_received',
        outcome: 'ok',
        distributorId: A,
        refType: 'payment',
        refId: '1234567890',
      });
    });
    t.s.registrarEvento({
      integration: 'mercadopago',
      operation: 'webhook_in',
      kind: 'webhook_received',
      outcome: 'ok',
      distributorId: A,
      refType: 'payment',
      refId: 'juan@correo.com',
    });
    t.s.registrarEvento({
      integration: 'mercadopago',
      operation: 'webhook_in',
      kind: 'webhook_received',
      outcome: 'ok',
      distributorId: 'no-es-uuid',
      refType: 'Pago Raro!',
      refId: '123',
    });
    const [primero, segundo, tercero] = t.eventos().map((e) => e.valores);
    expect(primero[12]).toBe('traza-123');
    expect(primero.slice(8, 10)).toEqual(['payment', '1234567890']);
    expect(segundo[12]).toBeNull();
    expect(segundo.slice(8, 10)).toEqual([null, null]);
    expect(tercero[3]).toBeNull();
    expect(tercero.slice(8, 10)).toEqual([null, null]);
  });

  it('un evento sin vincular queda con linked=false y sin empresa', () => {
    const t = armar();
    t.s.registrarEvento({
      integration: 'mercadopago',
      operation: 'webhook_in',
      kind: 'webhook_received',
      outcome: 'invalid_signature',
      linked: false,
      durationMs: 3.6,
    });
    const v = t.eventos()[0].valores;
    expect(v[3]).toBeNull();
    expect(v[4]).toBe(false);
    expect(v[7]).toBe(4);
  });
});

describe('IntegracionObservada: saneado en la escritura', () => {
  const sembrado = Object.assign(
    new Error(
      'Falló https://api.mercadopago.com/v1/payments/9?access_token=APP_USR-secreto123 para juan.perez@correo.com tel: +54 351 555-1234',
    ),
    {
      status: 500,
      response: {
        data: {
          message: 'invalid token',
          access_token: 'APP_USR-1234-clave-del-cuerpo',
          payer: { email: 'maria@correo.com', phone: '351-555-9999' },
          url: 'https://x.test/cb?token=abc123&x=1',
        },
      },
    },
  );

  it('ni el error ni el extracto guardan tokens, claves, correos, teléfonos ni query strings', async () => {
    const t = armar();
    await t.s
      .observar('mercadopago', 'payment_get', A, () => Promise.reject(sembrado))
      .catch(() => undefined);
    const v = t.eventos()[0].valores;
    const guardado = `${String(v[10])} ${String(v[11])}`;
    expect(guardado).not.toMatch(
      /secreto123|clave-del-cuerpo|juan\.perez|maria@|351 555|351-555|abc123|x=1|access_token=/,
    );
    expect(String(v[10])).toContain('[oculto]');
    expect(String(v[10]).length).toBeLessThanOrEqual(300);
    expect(String(v[11]).length).toBeLessThanOrEqual(1000);
  });

  it('un evento que llega con texto sin sanear también se sanea', () => {
    const t = armar();
    t.s.registrarEvento({
      integration: 'osrm',
      operation: 'probe',
      kind: 'probe_failed',
      outcome: 'error',
      error: 'falló http://osrm.local/table?key=SECRETO&b=1 con token=abc',
      responseExcerpt: 'Bearer abc.def.ghi x@y.com',
    });
    const v = t.eventos()[0].valores;
    expect(`${String(v[10])} ${String(v[11])}`).not.toMatch(
      /SECRETO|key=|token=abc|abc\.def|x@y/,
    );
  });

  it('recorta el error a 300 caracteres y el extracto a 1000', async () => {
    const t = armar();
    const grande = Object.assign(new Error('e '.repeat(500)), {
      response: { data: 'r '.repeat(2000) },
    });
    await t.s
      .observar('s3', 'put', null, () => Promise.reject(grande))
      .catch(() => undefined);
    const v = t.eventos()[0].valores;
    expect(String(v[10]).length).toBeLessThanOrEqual(300);
    expect(String(v[11]).length).toBeLessThanOrEqual(1000);
    expect(String(v[11]).length).toBeGreaterThan(300);
  });
});

describe('extractoDeRespuesta', () => {
  it('sin cuerpo no hay extracto', () => {
    expect(extractoDeRespuesta(new Error('x'))).toBeNull();
    expect(extractoDeRespuesta(null)).toBeNull();
    expect(extractoDeRespuesta({ response: { data: '' } })).toBeNull();
  });
  it('lee el cuerpo de la respuesta o el `body` del error', () => {
    expect(extractoDeRespuesta({ response: { data: 'hola' } })).toBe('hola');
    expect(extractoDeRespuesta({ body: { a: 1 } })).toBe('{"a":1}');
  });
  it('un cuerpo que no se puede serializar no rompe', () => {
    const circular: Record<string, unknown> = {};
    circular.yo = circular;
    expect(extractoDeRespuesta({ body: circular })).toBeNull();
  });
});

describe('indiceDeDemora', () => {
  it.each([
    [0, 0],
    [100, 0],
    [101, 1],
    [300, 1],
    [301, 2],
    [1000, 2],
    [1001, 3],
    [3000, 3],
    [3001, 4],
  ])('%i ms cae en el balde %i', (ms, indice) => {
    expect(indiceDeDemora(ms)).toBe(indice);
  });
});
