import type { DataSource } from 'typeorm';
import type { RedisService } from '../../redis/redis.service';
import {
  LOTE_DE_SESIONES_VENCIDAS,
  MAX_LOTES_POR_CORRIDA,
  SesionesVencidasCron,
} from './sesiones-vencidas.cron';

describe('SesionesVencidasCron', () => {
  let query: jest.Mock;
  let withLock: jest.Mock;
  let cron: SesionesVencidasCron;
  const AHORA = new Date('2026-11-28T12:00:00Z');

  /** `UPDATE` de TypeORM: `[filas, cantidad]`. */
  const lote = (cerradas: number) => Promise.resolve([[], cerradas]);

  beforeEach(() => {
    query = jest.fn();
    withLock = jest.fn((_k: string, _ttl: number, fn: () => Promise<unknown>) =>
      fn().then((valor) => ({ obtenido: true, valor })),
    );
    cron = new SesionesVencidasCron(
      { query } as unknown as DataSource,
      { withLock } as unknown as RedisService,
    );
  });

  it('cierra con expired sólo las abiertas y vencidas, por lote y sin tomar las que otro tiene', async () => {
    query.mockReturnValueOnce(lote(3));
    expect(await cron.barrer(AHORA)).toEqual({ closed: 3 });
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('"closed_at" IS NULL');
    expect(sql).toContain('"expires_at" <= $1');
    expect(sql).toContain('LIMIT $3');
    expect(sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(params).toEqual([AHORA, 'expired', LOTE_DE_SESIONES_VENCIDAS]);
  });

  it('sin vencidas hace una consulta y devuelve cero', async () => {
    query.mockReturnValueOnce(lote(0));
    expect(await cron.barrer(AHORA)).toEqual({ closed: 0 });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('un lote lleno pide otro hasta que uno viene corto, y suma todo', async () => {
    query
      .mockReturnValueOnce(lote(LOTE_DE_SESIONES_VENCIDAS))
      .mockReturnValueOnce(lote(LOTE_DE_SESIONES_VENCIDAS))
      .mockReturnValueOnce(lote(7));
    expect(await cron.barrer(AHORA)).toEqual({
      closed: 2 * LOTE_DE_SESIONES_VENCIDAS + 7,
    });
    expect(query).toHaveBeenCalledTimes(3);
  });

  it('tiene tope de lotes por corrida: lo que sobra lo toma la siguiente', async () => {
    query.mockImplementation(() => lote(LOTE_DE_SESIONES_VENCIDAS));
    await cron.barrer(AHORA);
    expect(query).toHaveBeenCalledTimes(MAX_LOTES_POR_CORRIDA);
  });

  it('es idempotente: la segunda pasada no encuentra nada que cerrar', async () => {
    query.mockReturnValueOnce(lote(5)).mockReturnValueOnce(lote(0));
    expect((await cron.barrer(AHORA)).closed).toBe(5);
    expect((await cron.barrer(AHORA)).closed).toBe(0);
  });

  it('corre bajo el cerrojo distribuido y devuelve el resultado para el registro de la corrida', async () => {
    query.mockReturnValueOnce(lote(2));
    expect(await cron.cerrarVencidas()).toEqual({ closed: 2 });
    expect(withLock).toHaveBeenCalledWith(
      SesionesVencidasCron.CERROJO,
      SesionesVencidasCron.CERROJO_TTL_MS,
      expect.any(Function),
    );
  });

  it('si otra instancia tiene el cerrojo no hace nada', async () => {
    withLock.mockResolvedValue({ obtenido: false });
    expect(await cron.cerrarVencidas()).toBeUndefined();
    expect(query).not.toHaveBeenCalled();
  });

  it('si el barrido falla no lanza: el error queda registrado y el tic siguiente reintenta', async () => {
    query.mockRejectedValue(new Error('base caída'));
    await expect(cron.cerrarVencidas()).resolves.toBeUndefined();
  });
});
