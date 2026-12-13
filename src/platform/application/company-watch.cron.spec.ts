import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { DataSource } from 'typeorm';
import type { NotificarAdminEvent } from '../../common/events/notificar-admin.event';
import {
  dentroDeCorrida,
  nuevaCorrida,
} from '../../process-run/process-run.context';
import type { RedisService } from '../../redis/redis.service';
import { CompanyWatchCron } from './company-watch.cron';

// 12:00 en Argentina.
const AHORA = new Date('2026-12-12T15:00:00Z');
const enDias = (dias: number) => new Date(Date.UTC(2026, 11, 12 + dias, 18));

function montar(opciones: {
  enPrueba?: Array<{ id: string; nombre: string; fin: Date }>;
  sinAdmin?: Array<{ id: string; nombre: string }>;
}) {
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>((sql) =>
    Promise.resolve(
      sql.includes('trial_ends_at')
        ? (opciones.enPrueba ?? [])
        : (opciones.sinAdmin ?? []),
    ),
  );
  const events = { emit: jest.fn() };
  const redis = {
    withLock: jest.fn(
      async (
        _clave: string,
        _ttl: number,
        fn: () => Promise<unknown>,
      ): Promise<{ obtenido: boolean; valor?: unknown }> => ({
        obtenido: true,
        valor: await fn(),
      }),
    ),
  };
  const cron = new CompanyWatchCron(
    { query } as unknown as DataSource,
    events as unknown as EventEmitter2,
    redis as unknown as RedisService,
  );
  const avisos = () =>
    events.emit.mock.calls.map(([, e]) => e as NotificarAdminEvent);
  return { cron, query, events, redis, avisos };
}

describe('CompanyWatchCron', () => {
  describe('pruebas', () => {
    it.each([
      [7, 7],
      [6, 7],
      [3, 3],
      [2, 3],
      [1, 1],
    ])(
      'a %i días del fin avisa el umbral de %i, a la bandeja de la plataforma',
      async (dias, umbral) => {
        const m = montar({
          enPrueba: [{ id: 'e1', nombre: 'Gas del Sur', fin: enDias(dias) }],
        });
        const r = await m.cron.barrer(AHORA);
        expect(r).toEqual({ trialEnding: 1, trialEnded: 0, withoutAdmin: 0 });
        expect(m.avisos()).toHaveLength(1);
        expect(m.avisos()[0]).toMatchObject({
          distributorId: null,
          kind: 'company_trial_ending',
          link: { entity: 'company', id: 'e1' },
          dedupeKey: `company-trial-ending:e1:${enDias(dias).toISOString().slice(0, 10)}:${umbral}`,
        });
      },
    );

    it('con más de 7 días no avisa', async () => {
      const m = montar({
        enPrueba: [{ id: 'e1', nombre: 'A', fin: enDias(8) }],
      });
      await m.cron.barrer(AHORA);
      expect(m.events.emit).not.toHaveBeenCalled();
    });

    it('el día que vence (pero más tarde) no avisa nada nuevo; al pasar el fin avisa que venció', async () => {
      const hoyMasTarde = new Date('2026-12-12T22:00:00Z');
      const m = montar({
        enPrueba: [{ id: 'e1', nombre: 'A', fin: hoyMasTarde }],
      });
      await m.cron.barrer(AHORA);
      expect(m.events.emit).not.toHaveBeenCalled();
      const r = await m.cron.barrer(new Date('2026-12-13T12:00:00Z'));
      expect(r.trialEnded).toBe(1);
      expect(m.avisos()[0]).toMatchObject({
        kind: 'company_trial_ended',
        dedupeKey: 'company-trial-ended:e1:2026-12-12',
      });
    });

    it('si se extiende la prueba, la clave es otra y vuelve a avisar', async () => {
      const a = montar({
        enPrueba: [{ id: 'e1', nombre: 'A', fin: enDias(7) }],
      });
      const b = montar({
        enPrueba: [{ id: 'e1', nombre: 'A', fin: enDias(7 + 7) }],
      });
      await a.cron.barrer(AHORA);
      await b.cron.barrer(new Date('2026-12-19T15:00:00Z'));
      expect(a.avisos()[0].dedupeKey).not.toBe(b.avisos()[0].dedupeKey);
    });

    it('una prueba vencida hace más de una semana no genera un aviso nuevo', async () => {
      const m = montar({
        enPrueba: [
          { id: 'e1', nombre: 'A', fin: new Date('2026-11-01T18:00:00Z') },
        ],
      });
      await m.cron.barrer(AHORA);
      expect(m.events.emit).not.toHaveBeenCalled();
    });

    it('sólo pide empresas vigentes, no suspendidas ni la propia', async () => {
      const m = montar({});
      await m.cron.barrer(AHORA);
      const sql = m.query.mock.calls
        .map(([s]) => s)
        .find((s) => s.includes('trial_ends_at'))!;
      expect(sql).toContain(`d."deletedAt" IS NULL`);
      expect(sql).toContain(`d."status" = 'active'`);
      expect(sql).toContain(`d."owned_by_platform" = false`);
      expect(sql).toContain(`s."is_internal" = false`);
      expect(sql).toContain(`s."status" = 'trial'`);
    });
  });

  describe('empresas sin administrador', () => {
    it('avisa una vez por semana por empresa', async () => {
      const m = montar({ sinAdmin: [{ id: 'e2', nombre: 'Gas Norte' }] });
      const r = await m.cron.barrer(AHORA);
      expect(r.withoutAdmin).toBe(1);
      expect(m.avisos()[0]).toMatchObject({
        distributorId: null,
        kind: 'company_without_admin',
        link: { entity: 'company', id: 'e2' },
        dedupeKey: 'company-without-admin:e2:2026-12-07',
      });
      // Un día después, misma semana: la misma clave (la bandeja no la repite).
      await m.cron.barrer(new Date('2026-12-13T15:00:00Z'));
      expect(m.avisos()[1].dedupeKey).toBe(m.avisos()[0].dedupeKey);
    });

    it('la consulta exige un admin dado de alta y no bloqueado, activo o en prueba, sin la propia ni empresas nuevas', async () => {
      const m = montar({});
      await m.cron.barrer(AHORA);
      const [sql, params] = m.query.mock.calls.find(([s]) =>
        s.includes('NOT EXISTS'),
      ) as [string, [Date]];
      expect(sql).toContain(`s."status" IN ('active', 'trial')`);
      expect(sql).toContain(`u."blocked" = false`);
      expect(sql).toContain(`u."deletedAt" IS NULL`);
      expect(sql).toContain(`d."owned_by_platform" = false`);
      expect(params[0].getTime()).toBe(AHORA.getTime() - 24 * 3_600_000);
    });
  });

  describe('corrida', () => {
    it('sin nada para vigilar queda sin trabajo', async () => {
      const m = montar({});
      const corrida = nuevaCorrida();
      await dentroDeCorrida(corrida, () => m.cron.barrer(AHORA));
      expect(corrida).toMatchObject({ skipped: true, idle: true });
    });

    it('con empresas vigiladas no queda sin trabajo aunque no haya nada que avisar', async () => {
      const m = montar({
        enPrueba: [{ id: 'e1', nombre: 'A', fin: enDias(30) }],
      });
      const corrida = nuevaCorrida();
      await dentroDeCorrida(corrida, () => m.cron.barrer(AHORA));
      expect(corrida.idle).toBe(false);
    });

    it('con el cerrojo propio barre y devuelve lo que avisó', async () => {
      const m = montar({ sinAdmin: [{ id: 'e1', nombre: 'A' }] });
      await expect(m.cron.vigilar()).resolves.toEqual({
        trialEnding: 0,
        trialEnded: 0,
        withoutAdmin: 1,
      });
    });

    it('con el cerrojo tomado por otra instancia queda saltada, no «sin trabajo», y no consulta', async () => {
      const m = montar({});
      m.redis.withLock.mockResolvedValue({ obtenido: false });
      const corrida = nuevaCorrida();
      await dentroDeCorrida(corrida, () => m.cron.vigilar());
      expect(corrida).toMatchObject({ skipped: true, idle: false });
      expect(m.query).not.toHaveBeenCalled();
    });

    it('un error de la base se cuenta como fatal y no se propaga', async () => {
      const m = montar({});
      m.query.mockRejectedValue(new Error('base caída'));
      const corrida = nuevaCorrida();
      await dentroDeCorrida(corrida, () => m.cron.vigilar());
      expect(corrida.fatal).toContain('base caída');
    });
  });
});
