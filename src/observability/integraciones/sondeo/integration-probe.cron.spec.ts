import type { TechnicalSettingsService } from '../../../distributor/technical-settings/technical-settings.service';
import {
  CLAVE_DE_LA_FRECUENCIA_DEL_SONDEO,
  PROCESO_DEL_SONDEO,
  TIC_DEL_SONDEO_MIN,
} from '../../../distributor/technical-settings/technical-settings';
import { ProcessName } from '../../../process-run/domain/process-catalog';
import type { RedisService } from '../../../redis/redis.service';
import type { ConsultasDeIntegraciones } from '../consultas-de-integraciones';
import type { IntegrationSummaryDto } from '../dto/integraciones.dto';
import { SIN_EMPRESA, SONDEABLES } from '../integraciones';
import { IntegrationProbeCron } from './integration-probe.cron';
import type {
  ResultadoDelSondeo,
  SondeoDeIntegraciones,
} from './sondeo-de-integraciones';

const fila = (
  integration: string,
  state: string,
  lastError: string | null = null,
): IntegrationSummaryDto =>
  ({ integration, state, lastError }) as IntegrationSummaryDto;

function armar(
  opciones: {
    sondeos?: Record<string, Partial<ResultadoDelSondeo> | 'cuelga'>;
    estados?: IntegrationSummaryDto[];
    frecuencia?: number | 'falla';
    lePermite?: boolean;
    cerrojoTomado?: boolean;
  } = {},
) {
  const sondeadas: string[] = [];
  const pasivas: Array<[string, boolean, string | null]> = [];
  const sondear = jest.fn((integracion: string) => {
    sondeadas.push(integracion);
    const r = opciones.sondeos?.[integracion];
    if (r === 'cuelga') return new Promise<never>(() => undefined);
    return Promise.resolve({
      integration: integracion,
      configured: true,
      ok: true,
      durationMs: 5,
      error: null,
      ...r,
    });
  });
  const evaluarPasiva = jest.fn(
    (i: string, caida: boolean, e: string | null) => {
      pasivas.push([i, caida, e]);
      return Promise.resolve();
    },
  );
  const sondeo = { sondear, evaluarPasiva } as unknown as SondeoDeIntegraciones;
  const consultas = {
    resumen: jest.fn(() =>
      Promise.resolve(
        opciones.estados ?? [
          fila('mercadopago', 'ok'),
          fila('firebase_auth', 'ok'),
          fila('fcm', 'ok'),
          fila('document_reader', 'ok'),
        ],
      ),
    ),
  } as unknown as ConsultasDeIntegraciones;
  const vigentes = jest.fn(() =>
    opciones.frecuencia === 'falla'
      ? Promise.reject(new Error('Redis caído'))
      : Promise.resolve({
          valores: {
            frequencyMinutes: opciones.frecuencia ?? TIC_DEL_SONDEO_MIN,
          },
        }),
  );
  const ajustes = { vigentes } as unknown as TechnicalSettingsService;
  const marcas: Array<[string, number]> = [];
  const withLock = jest.fn(
    async (_c: string, _t: number, fn: () => Promise<unknown>) =>
      opciones.cerrojoTomado
        ? { obtenido: false }
        : { obtenido: true, valor: await fn() },
  );
  const redis = {
    setIfAbsentMs: jest.fn((clave: string, ms: number) => {
      marcas.push([clave, ms]);
      return Promise.resolve(opciones.lePermite ?? true);
    }),
    withLock,
  } as unknown as RedisService;
  const cron = new IntegrationProbeCron(sondeo, consultas, ajustes, redis);
  return {
    cron,
    sondear,
    evaluarPasiva,
    vigentes,
    withLock,
    sondeadas,
    pasivas,
    marcas,
  };
}

describe('IntegrationProbeCron', () => {
  it('está en el catálogo de procesos y su frecuencia es un ajuste técnico de la plataforma', () => {
    expect(ProcessName.INTEGRATION_PROBE).toBe('integration_probe');
    expect(CLAVE_DE_LA_FRECUENCIA_DEL_SONDEO).toBe(
      `${PROCESO_DEL_SONDEO}.frequencyMinutes`,
    );
  });

  it('sondea S3, OSRM, Resend, Redis y Postgres y mira las pasivas por su estado', async () => {
    const t = armar({
      estados: [
        fila('mercadopago', 'down', 'HTTP 503'),
        fila('firebase_auth', 'ok'),
        fila('fcm', 'degraded'),
        fila('document_reader', 'not_configured'),
      ],
    });
    const r = await t.cron.ciclo();
    expect([...t.sondeadas].sort()).toEqual([...SONDEABLES].sort());
    expect(r).toEqual({
      probed: SONDEABLES.length,
      failed: 0,
      notConfigured: 0,
      passiveDown: 1,
    });
    // Sólo `down` cuenta como falla de una pasiva; la que no está configurada no se evalúa.
    expect(t.pasivas.sort()).toEqual(
      [
        ['firebase_auth', false, null],
        ['fcm', false, null],
        ['mercadopago', true, 'HTTP 503'],
      ].sort(),
    );
  });

  it('una pasiva sin tráfico (`unknown`) no se evalúa: no se da por recuperada sólo porque dejó de recibir llamadas', async () => {
    const t = armar({
      estados: [fila('mercadopago', 'unknown'), fila('fcm', 'ok')],
    });
    await t.cron.ciclo();
    expect(t.pasivas).toEqual([['fcm', false, null]]);
  });

  it('cuenta los sondeos fallidos y los de las integraciones sin configurar', async () => {
    const t = armar({
      sondeos: {
        s3: { ok: false, error: 'HTTP 503' },
        osrm: { configured: false, ok: false },
      },
    });
    expect(await t.cron.ciclo()).toMatchObject({
      probed: 3,
      failed: 1,
      notConfigured: 1,
    });
  });

  it('un sondeo que lanza o se cuelga no frena a los demás ni al ciclo', async () => {
    const t = armar();
    t.sondear.mockImplementation((i: string) =>
      i === 's3'
        ? Promise.reject(new Error('inesperado'))
        : Promise.resolve({
            integration: i,
            configured: true,
            ok: true,
            durationMs: 1,
            error: null,
          }),
    );
    const r = await t.cron.ejecutar();
    expect(r).toMatchObject({ failed: 1, probed: SONDEABLES.length - 1 });
    // El ciclo siguió: las pasivas también se evaluaron.
    expect(t.evaluarPasiva).toHaveBeenCalled();
  });

  it('con el cerrojo de otra instancia no hace nada', async () => {
    const t = armar({ cerrojoTomado: true });
    expect(await t.cron.ejecutar()).toBeUndefined();
    expect(t.sondear).not.toHaveBeenCalled();
  });

  it('la ejecución completa devuelve el resultado del ciclo', async () => {
    const t = armar();
    expect(await t.cron.ejecutar()).toMatchObject({
      probed: SONDEABLES.length,
    });
    expect(t.withLock).toHaveBeenCalledWith(
      IntegrationProbeCron.CERROJO,
      IntegrationProbeCron.CERROJO_TTL_MS,
      expect.any(Function),
    );
  });

  describe('frecuencia', () => {
    it('lee el ajuste general (sin empresa) y no corre antes de tiempo', async () => {
      const t = armar({ frecuencia: 15, lePermite: false });
      const r = await t.cron.ciclo();
      expect(t.vigentes).toHaveBeenCalledWith(SIN_EMPRESA, PROCESO_DEL_SONDEO);
      expect(t.marcas).toEqual([
        ['integration-probe:ultima', 15 * 60_000 - 30_000],
      ]);
      expect(t.sondear).not.toHaveBeenCalled();
      expect(r).toEqual({
        probed: 0,
        failed: 0,
        notConfigured: 0,
        passiveDown: 0,
      });
    });

    it('con la frecuencia de fábrica corre en cada tic de 5 minutos', async () => {
      const t = armar();
      await t.cron.ciclo();
      expect(t.marcas[0][1]).toBeLessThan(5 * 60_000);
      expect(t.sondeadas.length).toBe(SONDEABLES.length);
    });

    it('si no puede leer el ajuste rige la frecuencia de fábrica', async () => {
      const t = armar({ frecuencia: 'falla' });
      await t.cron.ciclo();
      expect(t.marcas[0][1]).toBe(TIC_DEL_SONDEO_MIN * 60_000 - 30_000);
      expect(t.sondeadas.length).toBe(SONDEABLES.length);
    });
  });
});
