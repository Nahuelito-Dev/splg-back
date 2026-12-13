import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CHECK_SIN_TECNICOS as CHECK_SIN_TECNICOS_MIGRADO } from '../../migrations/1795000000510-AjustesTecnicosDeLaPlataforma';
import {
  AJUSTES_VIGENTES as AJUSTES,
  CHECK_VALOR_VIGENTE as CHECK_VALOR,
} from '../../migrations/1795000000532-AjusteDelSondeoDeIntegraciones';
import { CHECK_SIN_TECNICOS } from '../entities/module-config.entity';
import { ESQUEMAS } from '../process-config';
import {
  AJUSTES_TECNICOS,
  CAMPOS_DE_LA_PLATAFORMA,
  CHECK_VALOR_DEL_AJUSTE,
  valorDeAjusteValido,
} from './technical-settings';
import { TechnicalSettingsService } from './technical-settings.service';

const RETRY = 'scheduled_tasks.dispatchRetrySeconds';

describe('Ajustes técnicos', () => {
  describe('catálogo', () => {
    it('la migración usa los mismos ajustes, rangos, pasos y valores de fábrica', () => {
      expect(AJUSTES).toEqual(
        AJUSTES_TECNICOS.map((a) => [
          a.process,
          a.field,
          a.default,
          a.min,
          a.max,
          a.step,
        ]),
      );
      expect(CHECK_VALOR).toBe(CHECK_VALOR_DEL_AJUSTE);
      expect(CHECK_SIN_TECNICOS_MIGRADO).toBe(CHECK_SIN_TECNICOS);
    });

    it('todo campo de la plataforma existe en el esquema de su proceso y es entero', () => {
      for (const [proceso, campos] of Object.entries(CAMPOS_DE_LA_PLATAFORMA)) {
        for (const campo of campos) {
          const c = ESQUEMAS[proceso as keyof typeof ESQUEMAS].fields.find(
            (f) => f.key === campo,
          );
          expect(c?.type).toBe('integer');
        }
      }
    });

    it('el valor de fábrica de cada ajuste es válido', () => {
      for (const a of AJUSTES_TECNICOS) {
        expect(valorDeAjusteValido(a, a.default)).toBe(true);
      }
    });
  });

  describe('servicio', () => {
    const repo = {
      find: jest.fn(),
      manager: {
        transaction: jest.fn((fn: (m: unknown) => unknown) => fn(tx)),
      },
    };
    const tx = { query: jest.fn().mockResolvedValue(undefined) };
    const redis = { incr: jest.fn(), get: jest.fn() };
    const service = new TechnicalSettingsService(repo as never, redis as never);
    const fila = (
      value: number | null,
      distributorId: string | null,
      updatedAt = new Date('2026-12-12T10:00:00Z'),
    ) => ({
      settingKey: RETRY,
      value,
      distributorId,
      updatedAt,
      updatedByUserId: 'u1',
    });
    const vigente = async () =>
      (await service.vigentes('d1', 'scheduled_tasks')).valores
        .dispatchRetrySeconds;

    beforeEach(() => {
      jest.clearAllMocks();
      redis.incr.mockResolvedValue(1);
    });

    it.each([
      ['nada fijado: el de fábrica', [], 60],
      ['sólo el general', [fila(30, null)], 30],
      ['la excepción gana al general', [fila(30, null), fila(45, 'd1')], 45],
      ['excepción quitada: el general', [fila(null, 'd1'), fila(30, null)], 30],
      [
        'las dos quitadas: el de fábrica',
        [fila(null, 'd1'), fila(null, null)],
        60,
      ],
      ['un valor inválido en la base no rige', [fila(20, 'd1')], 60],
    ])('%s', async (_caso, filas, esperado) => {
      repo.find.mockResolvedValue(filas);
      expect(await vigente()).toBe(esperado);
    });

    it('informa el último cambio que alcanza a la empresa', async () => {
      const ultimo = new Date('2026-12-12T12:00:00Z');
      repo.find.mockResolvedValue([fila(30, null, ultimo), fila(45, 'd1')]);
      const v = await service.vigentes('d1', 'scheduled_tasks');
      expect(v.updatedAt).toBe(ultimo);
    });

    it('un proceso sin ajustes no consulta la base', async () => {
      expect(await service.vigentes('d1', 'repurchase')).toEqual({
        valores: {},
        updatedAt: null,
        updatedByUserId: null,
      });
      expect(repo.find).not.toHaveBeenCalled();
    });

    const cambio = (value: number | null, key = RETRY) => ({
      key,
      distributorId: null,
      value,
      reason: 'Hora pico',
      actorUserId: 'u1',
    });

    it('fija dentro de una transacción y recién después avisa el cambio', async () => {
      await service.fijar([cambio(30)]);
      expect(tx.query).toHaveBeenCalledWith(
        expect.stringContaining('WHERE "distributor_id" IS NULL'),
        [RETRY, null, 30, 'Hora pico', 'u1'],
      );
      expect(redis.incr).toHaveBeenCalledWith('technical-settings:gen');
      expect(tx.query.mock.invocationCallOrder[0]).toBeLessThan(
        redis.incr.mock.invocationCallOrder[0],
      );
    });

    it('con un valor inválido entre varios no escribe ninguno', async () => {
      await expect(
        service.fijar([cambio(30), cambio(20)]),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(tx.query).not.toHaveBeenCalled();
    });

    it('un ajuste desconocido es 404 con código', async () => {
      const error = await service
        .fijar([cambio(1, 'inventado.x')])
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(NotFoundException);
      expect(error).toMatchObject({
        response: { code: 'TECHNICAL_SETTING_UNKNOWN' },
      });
    });

    it('si Redis no responde, el cambio queda guardado', async () => {
      redis.incr.mockRejectedValue(new Error('sin redis'));
      await expect(service.fijar([cambio(null)])).resolves.toBeUndefined();
      expect(tx.query).toHaveBeenCalledTimes(1);
    });

    it('en la transacción de otro no avisa: todavía puede deshacerse', async () => {
      const otra = { query: jest.fn() };
      await service.fijar([cambio(30)], otra as never);
      expect(otra.query).toHaveBeenCalledTimes(1);
      expect(redis.incr).not.toHaveBeenCalled();
    });
  });
});
