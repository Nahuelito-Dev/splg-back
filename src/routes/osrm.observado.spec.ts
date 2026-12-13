import { ConfigService } from '@nestjs/config';
import { crearObservadaDePrueba } from '../observability/integraciones/testing/observada-de-prueba';
import { OsrmTableMatrixAdapter } from './osrm-table.adapter';
import { PuntoDeRuta } from './polyline';
import { RoutePathService } from './route-path.service';
import type { FetchFn } from './routes.service';

const PUNTOS: PuntoDeRuta[] = [
  { lat: -27.36, lng: -55.9 },
  { lat: -27.37, lng: -55.91 },
];
const config = (env: Record<string, string | undefined>) =>
  ({ get: (k: string) => env[k] }) as unknown as ConfigService;
const OSRM = { OSRM_BASE_URL: 'http://osrm.local' };
const respuesta = (cuerpo: unknown, ok = true, status = 200) =>
  Promise.resolve({ ok, status, json: () => Promise.resolve(cuerpo) });
const tablaOk = () =>
  respuesta({
    code: 'Ok',
    durations: [
      [0, 60],
      [60, 0],
    ],
    distances: [
      [0, 1000],
      [1000, 0],
    ],
  });

describe('OsrmTableMatrixAdapter observado', () => {
  const armar = (http: jest.Mock, env = OSRM) => {
    const t = crearObservadaDePrueba();
    const adapter = new OsrmTableMatrixAdapter(
      config(env),
      http as unknown as FetchFn,
      t.obs,
    );
    return { t, adapter };
  };

  it('con OSRM respondiendo la llamada es correcta y no hay fallback', async () => {
    const { t, adapter } = armar(jest.fn(() => tablaOk()));
    const m = await adapter.matrix(PUNTOS);
    expect(m.source).toBe('osrm');
    expect(await t.llamadas()).toEqual([
      expect.objectContaining({
        integration: 'osrm',
        operation: 'table',
        calls: 1,
        fallbacks: 0,
        errors: 0,
      }),
    ]);
    expect(t.eventos()).toHaveLength(0);
  });

  it('con OSRM apagado el armado sigue en línea recta y cuenta como fallback, no como error', async () => {
    const http = jest.fn(() =>
      Promise.reject(
        new Error('connect ECONNREFUSED http://osrm.local?key=SECRETO'),
      ),
    );
    const { t, adapter } = armar(http);
    const m = await adapter.matrix(PUNTOS);
    expect(m.source).toBe('haversine');
    expect(m.minutes[0][1]).toBeGreaterThan(0);
    expect(await t.llamadas()).toEqual([
      expect.objectContaining({
        calls: 1,
        fallbacks: 1,
        errors: 0,
        timeouts: 0,
      }),
    ]);
    const [evento] = t.eventos();
    expect(evento).toMatchObject({ kind: 'fallback', integration: 'osrm' });
    expect(evento.error).toContain('ECONNREFUSED');
    expect(evento.error).not.toContain('SECRETO');
  });

  it('durationsTo cae en línea recta con el mismo criterio', async () => {
    const http = jest.fn(() => respuesta({}, false, 502));
    const { t, adapter } = armar(http);
    const d = await adapter.durationsTo([PUNTOS[0]], PUNTOS[1]);
    expect(d.source).toBe('haversine');
    expect(await t.llamadas()).toEqual([
      expect.objectContaining({ calls: 1, fallbacks: 1 }),
    ]);
    const ok = armar(
      jest.fn(() => respuesta({ code: 'Ok', durations: [[60], [0]] })),
    );
    expect((await ok.adapter.durationsTo([PUNTOS[0]], PUNTOS[1])).source).toBe(
      'osrm',
    );
    expect(await ok.t.llamadas()).toEqual([
      expect.objectContaining({ calls: 1, fallbacks: 0 }),
    ]);
  });

  it('sin OSRM configurado, con un solo punto o con demasiados orígenes no cuenta llamadas', async () => {
    const http = jest.fn();
    const { t, adapter } = armar(http, { NODE_ENV: 'production' } as never);
    await adapter.matrix(PUNTOS);
    await adapter.durationsTo([PUNTOS[0]], PUNTOS[1]);
    const solo = armar(http);
    await solo.adapter.matrix([PUNTOS[0]]);
    await solo.adapter.durationsTo([], PUNTOS[1]);
    const muchos = Array.from({ length: 120 }, () => PUNTOS[0]);
    await solo.adapter.durationsTo(muchos, PUNTOS[1]);
    expect(await t.llamadas()).toEqual([]);
    expect(await solo.t.llamadas()).toEqual([]);
    expect(http).not.toHaveBeenCalled();
  });

  it('estaConfigurado refleja la URL', () => {
    expect(armar(jest.fn()).adapter.estaConfigurado()).toBe(true);
    expect(
      armar(jest.fn(), {
        NODE_ENV: 'production',
      } as never).adapter.estaConfigurado(),
    ).toBe(false);
  });

  it('probe pide una tabla de dos puntos con plazo corto y lanza si OSRM falla', async () => {
    const http = jest.fn(() => tablaOk());
    const { adapter } = armar(http);
    await adapter.probe();
    const url = (http.mock.calls[0] as unknown as [string])[0];
    expect(url).toContain('/table/v1/driving/');
    expect(url.split('/driving/')[1].split('?')[0].split(';')).toHaveLength(2);
    http.mockImplementationOnce(() => respuesta({}, false, 503));
    await expect(adapter.probe()).rejects.toThrow('HTTP 503');
    http.mockImplementationOnce(() => respuesta({ code: 'NoSegment' }));
    await expect(adapter.probe()).rejects.toThrow('code NoSegment');
    await expect(
      armar(jest.fn(), { NODE_ENV: 'production' } as never).adapter.probe(),
    ).rejects.toThrow('no está configurado');
  });
});

describe('RoutePathService con OSRM observado', () => {
  const redis = {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue('OK'),
    incr: jest.fn().mockResolvedValue(1),
    expire: jest.fn().mockResolvedValue(1),
  };

  it('cada tramo de OSRM es una llamada `route`; si falla, es un error (no hay línea recta)', async () => {
    const t = crearObservadaDePrueba();
    const http = jest.fn(() => Promise.reject(new Error('HTTP 500')));
    const service = new RoutePathService(
      config(OSRM),
      redis as never,
      http as unknown as FetchFn,
      t.obs,
    );
    await expect(
      service.trazar('d1', 'clave', [
        { lat: -27.36, lng: -55.9 },
        { lat: -27.37, lng: -55.91 },
      ]),
    ).rejects.toBeDefined();
    expect(await t.llamadas()).toEqual([
      expect.objectContaining({
        integration: 'osrm',
        operation: 'route',
        calls: 1,
        errors: 1,
        fallbacks: 0,
      }),
    ]);
  });
});
