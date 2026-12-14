import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { RedisService } from '../../../redis/redis.service';
import {
  FILAS_POR_LOTE_DE_PURGA,
  IntegrationPurgeCron,
} from './integration-purge.cron';

const AHORA = new Date('2026-12-13T07:40:00Z');
const DIA = 24 * 3600_000;

function armar(
  opciones: {
    entorno?: Record<string, number>;
    /** Filas que borra cada llamada, en orden. */
    borradas?: number[];
    cerrojoTomado?: boolean;
  } = {},
) {
  const consultas: Array<{ sql: string; valores: unknown[] }> = [];
  const borradas = [...(opciones.borradas ?? [])];
  const db = {
    query: jest.fn((sql: string, valores: unknown[]) => {
      consultas.push({ sql, valores });
      return Promise.resolve([[], borradas.shift() ?? 0]);
    }),
  } as unknown as DataSource;
  const config = {
    get: (variable: string, porOmision: number) =>
      opciones.entorno?.[variable] ?? porOmision,
  } as unknown as ConfigService;
  const withLock = jest.fn(
    async (_c: string, _t: number, fn: () => Promise<unknown>) =>
      opciones.cerrojoTomado
        ? { obtenido: false }
        : { obtenido: true, valor: await fn() },
  );
  const redis = { withLock } as unknown as RedisService;
  return {
    cron: new IntegrationPurgeCron(db, config, redis),
    consultas,
    withLock,
  };
}

describe('IntegrationPurgeCron', () => {
  it('purga las llamadas a los 7 días, los eventos a los 30 y los de pagos de Mercado Pago a los 180', async () => {
    const t = armar();
    await t.cron.purgar(AHORA);
    expect(t.consultas).toHaveLength(3);
    const [llamadas, pagos, eventos] = t.consultas;

    expect(llamadas.sql).toContain('DELETE FROM "integration_call_minute"');
    expect((llamadas.valores[0] as Date).getTime()).toBe(
      AHORA.getTime() - 7 * DIA,
    );

    expect(pagos.sql).toContain(
      `"integration" = 'mercadopago' AND "ref_type" = 'payment'`,
    );
    expect(pagos.sql).not.toContain('NOT (');
    expect((pagos.valores[0] as Date).getTime()).toBe(
      AHORA.getTime() - 180 * DIA,
    );

    // El resto de los eventos NO incluye los de pagos: ésos viven 180 días.
    expect(eventos.sql).toContain(
      `NOT ("integration" = 'mercadopago' AND "ref_type" = 'payment')`,
    );
    expect((eventos.valores[0] as Date).getTime()).toBe(
      AHORA.getTime() - 30 * DIA,
    );
  });

  it('cada plazo se cambia con su variable de entorno', async () => {
    const t = armar({
      entorno: {
        INTEGRATION_MINUTE_RETENTION_DAYS: 3,
        INTEGRATION_EVENT_RETENTION_DAYS: 10,
        PAYMENT_EVENT_RETENTION_DAYS: 90,
      },
    });
    await t.cron.purgar(AHORA);
    expect(
      t.consultas.map(
        (c) => (AHORA.getTime() - (c.valores[0] as Date).getTime()) / DIA,
      ),
    ).toEqual([3, 90, 10]);
  });

  it('borra en lotes de 5000 hasta que uno sale incompleto y suma lo borrado', async () => {
    const t = armar({
      borradas: [
        FILAS_POR_LOTE_DE_PURGA,
        FILAS_POR_LOTE_DE_PURGA,
        120, // llamadas: 10 120
        0, // pagos
        7, // eventos
      ],
    });
    const r = await t.cron.purgar(AHORA);
    expect(r).toEqual({ minutes: 10_120, paymentEvents: 0, events: 7 });
    expect(t.consultas).toHaveLength(5);
    expect(t.consultas[0].sql).toContain(`LIMIT ${FILAS_POR_LOTE_DE_PURGA}`);
  });

  it('corre con cerrojo y devuelve el resultado', async () => {
    const t = armar({ borradas: [3, 2, 1] });
    expect(await t.cron.ejecutar()).toEqual({
      minutes: 3,
      paymentEvents: 2,
      events: 1,
    });
    expect(t.withLock).toHaveBeenCalledWith(
      IntegrationPurgeCron.CERROJO,
      IntegrationPurgeCron.CERROJO_TTL_MS,
      expect.any(Function),
    );
  });

  it('con el cerrojo de otra instancia no borra nada', async () => {
    const t = armar({ cerrojoTomado: true });
    expect(await t.cron.ejecutar()).toBeUndefined();
    expect(t.consultas).toEqual([]);
  });

  it('si la base falla, la ejecución no lanza (queda como error de la corrida)', async () => {
    const t = armar();
    t.withLock.mockRejectedValue(new Error('base caída'));
    await expect(t.cron.ejecutar()).resolves.toBeUndefined();
  });
});
