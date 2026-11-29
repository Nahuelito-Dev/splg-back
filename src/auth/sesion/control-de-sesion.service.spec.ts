import { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import { RedisService } from '../../redis/redis.service';
import { RequestSource } from '../enum/request-source.enum';
import {
  claveDeSesion,
  ControlDeSesionService,
  VIGENCIA_DE_ABIERTA_EN_CACHE_SEC,
  VIGENCIA_DE_CERRADA_EN_CACHE_SEC,
  VIGENCIA_DE_PENDIENTE_EN_CACHE_SEC,
} from './control-de-sesion.service';
import {
  MotivoDeCierreDeSesion,
  UserSession,
} from './entities/user-session.entity';

const ID = '6f1c5a52-6a3e-4d6c-9a0e-2f7b6a1d9c11';
const OTRO_ID = '7a2d4c6e-8f0a-4b1c-9d3e-5f7a9b1c3d5e';

/** Un Redis en memoria con lo que usa el control (y la opción de caerse). */
class RedisDePrueba {
  datos = new Map<string, { valor: string; ttl: number }>();
  caido = false;
  get = jest.fn((k: string) => this.op(() => this.datos.get(k)?.valor ?? null));
  setex = jest.fn((k: string, ttl: number, valor: string) =>
    this.op(() => {
      this.datos.set(k, { valor, ttl });
    }),
  );
  setexSiNoExiste = jest.fn((k: string, ttl: number, valor: string) =>
    this.op(() => {
      if (this.datos.has(k)) return false;
      this.datos.set(k, { valor, ttl });
      return true;
    }),
  );
  private op<T>(fn: () => T): Promise<T> {
    return this.caido
      ? Promise.reject(new Error('ECONNREFUSED'))
      : Promise.resolve(fn());
  }
}

describe('ControlDeSesionService', () => {
  let redis: RedisDePrueba;
  let filas: Array<
    Pick<UserSession, 'sessionId' | 'userId' | 'clientSource' | 'closeReason'>
  >;
  let findOne: jest.Mock;
  let find: jest.Mock;
  let config: Record<string, unknown>;
  let control: ControlDeSesionService;

  beforeEach(() => {
    redis = new RedisDePrueba();
    filas = [
      {
        sessionId: ID,
        userId: 'u-ana',
        clientSource: RequestSource.ADMIN_PANEL,
        closeReason: null,
      },
    ];
    findOne = jest.fn(({ where }: { where: { sessionId: string } }) =>
      Promise.resolve(
        filas.find((f) => f.sessionId === where.sessionId) ?? null,
      ),
    );
    find = jest.fn().mockResolvedValue([]);
    config = {};
    ControlDeSesionService.RETROCESO_MS = [0, 0, 0];
    control = new ControlDeSesionService(
      { findOne, find } as unknown as Repository<UserSession>,
      redis as unknown as RedisService,
      { get: (k: string) => config[k] } as unknown as ConfigService,
    );
  });

  describe('exigida', () => {
    it('por omisión no se exige en ninguna aplicación', () => {
      expect(control.exigida(RequestSource.ADMIN_PANEL)).toBe(false);
      expect(control.exigida(RequestSource.CUSTOMER_APP)).toBe(false);
      expect(control.exigida(RequestSource.DELIVERY_APP)).toBe(false);
    });

    it('SESION_UNICA_PANEL es sólo del panel; SESION_UNICA_APPS, de las dos apps', () => {
      config.SESION_UNICA_PANEL = true;
      expect(control.exigida(RequestSource.ADMIN_PANEL)).toBe(true);
      expect(control.exigida(RequestSource.CUSTOMER_APP)).toBe(false);

      config = { SESION_UNICA_APPS: 'true' };
      expect(control.exigida(RequestSource.ADMIN_PANEL)).toBe(false);
      expect(control.exigida(RequestSource.CUSTOMER_APP)).toBe(true);
      expect(control.exigida(RequestSource.DELIVERY_APP)).toBe(true);
    });

    it('un valor que no es verdadero no la prende', () => {
      config.SESION_UNICA_PANEL = 'false';
      expect(control.exigida(RequestSource.ADMIN_PANEL)).toBe(false);
    });
  });

  describe('evaluar', () => {
    it('sin encabezado pasa, salvo que la aplicación lo exija: SESSION_REQUIRED', async () => {
      expect(
        await control.evaluar(undefined, 'u-ana', RequestSource.ADMIN_PANEL),
      ).toBeNull();
      expect(
        await control.evaluar('', 'u-ana', RequestSource.ADMIN_PANEL),
      ).toBeNull();
      config.SESION_UNICA_PANEL = true;
      expect(
        await control.evaluar(undefined, 'u-ana', RequestSource.ADMIN_PANEL),
      ).toBe('SESSION_REQUIRED');
      expect(findOne).not.toHaveBeenCalled();
    });

    it('abierta, de la cuenta y de la aplicación: pasa', async () => {
      expect(
        await control.evaluar(ID, 'u-ana', RequestSource.ADMIN_PANEL),
      ).toBeNull();
    });

    it('un id que no es uuid (o varios valores) es SESSION_INVALID sin tocar la base', async () => {
      for (const malo of ['abc', `${ID}, ${OTRO_ID}`, ['x'], 12]) {
        expect(
          await control.evaluar(malo, 'u-ana', RequestSource.ADMIN_PANEL),
        ).toBe('SESSION_INVALID');
      }
      expect(findOne).not.toHaveBeenCalled();
    });

    it('inexistente, de otra cuenta o de otra aplicación: SESSION_INVALID', async () => {
      expect(
        await control.evaluar(OTRO_ID, 'u-ana', RequestSource.ADMIN_PANEL),
      ).toBe('SESSION_INVALID');
      expect(
        await control.evaluar(ID, 'u-beto', RequestSource.ADMIN_PANEL),
      ).toBe('SESSION_INVALID');
      expect(
        await control.evaluar(ID, 'u-ana', RequestSource.CUSTOMER_APP),
      ).toBe('SESSION_INVALID');
    });

    it('cerrada por reemplazo: SESSION_REPLACED; por cualquier otro motivo: SESSION_CLOSED', async () => {
      filas[0].closeReason = MotivoDeCierreDeSesion.REPLACED;
      expect(
        await control.evaluar(ID, 'u-ana', RequestSource.ADMIN_PANEL),
      ).toBe('SESSION_REPLACED');
      for (const motivo of Object.values(MotivoDeCierreDeSesion).filter(
        (m) => m !== MotivoDeCierreDeSesion.REPLACED,
      )) {
        redis.datos.clear();
        filas[0].closeReason = motivo;
        expect(
          await control.evaluar(ID, 'u-ana', RequestSource.ADMIN_PANEL),
        ).toBe('SESSION_CLOSED');
      }
    });

    it('verificar lanza el 401 con el code y el mensaje en castellano', async () => {
      filas[0].closeReason = MotivoDeCierreDeSesion.REPLACED;
      await expect(
        control.verificar(ID, 'u-ana', RequestSource.ADMIN_PANEL),
      ).rejects.toMatchObject({
        status: 401,
        response: {
          statusCode: 401,
          code: 'SESSION_REPLACED',
          message:
            'Tu sesión se abrió en otro lugar: volvé a iniciar sesión para seguir acá',
        },
      });
      await expect(
        control.verificar(ID, 'u-beto', RequestSource.ADMIN_PANEL),
      ).rejects.toMatchObject({ response: { code: 'SESSION_INVALID' } });
    });
  });

  describe('cierre durable (marca pendiente antes del commit)', () => {
    const ANA = {
      sessionId: ID,
      userId: 'u-ana',
      clientSource: RequestSource.ADMIN_PANEL,
    };

    it('marcarPendientes pisa la abierta cacheada: desde ahí se lee la base y nadie la vuelve a guardar abierta', async () => {
      await control.evaluar(ID, 'u-ana', RequestSource.ADMIN_PANEL);
      await control.marcarPendientes([ANA]);
      expect(redis.datos.get(claveDeSesion(ID))?.ttl).toBe(
        VIGENCIA_DE_PENDIENTE_EN_CACHE_SEC,
      );

      // Antes del commit la base todavía dice abierta: pasa, pero no se cachea.
      expect(
        await control.evaluar(ID, 'u-ana', RequestSource.ADMIN_PANEL),
      ).toBeNull();
      expect(redis.datos.get(claveDeSesion(ID))?.valor).toBe(
        '{"pendiente":true}',
      );
      // Ya confirmado el cierre, la base manda aunque no haya llegado la marca.
      filas[0].closeReason = MotivoDeCierreDeSesion.REPLACED;
      expect(
        await control.evaluar(ID, 'u-ana', RequestSource.ADMIN_PANEL),
      ).toBe('SESSION_REPLACED');
    });

    it('si Redis no responde al marcar pendiente: 503 SESSION_CACHE_UNAVAILABLE (el cierre no se aplica)', async () => {
      redis.caido = true;
      await expect(control.marcarPendientes([ANA])).rejects.toMatchObject({
        status: 503,
        response: { code: 'SESSION_CACHE_UNAVAILABLE' },
      });
    });

    it('falla el SETEX de la marca cerrada y Redis vuelve: la vieja NO pasa (la pendiente manda a la base)', async () => {
      await control.evaluar(ID, 'u-ana', RequestSource.ADMIN_PANEL);
      await control.marcarPendientes([ANA]);
      filas[0].closeReason = MotivoDeCierreDeSesion.REPLACED;
      redis.caido = true;
      await control.marcarCerradas([ANA], MotivoDeCierreDeSesion.REPLACED);
      expect(redis.setex).toHaveBeenCalledTimes(1 + 4);
      redis.caido = false;

      expect(
        await control.evaluar(ID, 'u-ana', RequestSource.ADMIN_PANEL),
      ).toBe('SESSION_REPLACED');
    });

    it('marcarCerradas reintenta: una falla pasajera igual deja la marca', async () => {
      redis.setex.mockRejectedValueOnce(new Error('ECONNRESET'));
      await control.marcarCerradas([ANA], MotivoDeCierreDeSesion.LOGOUT);
      expect(redis.datos.get(claveDeSesion(ID))?.valor).toContain('logout');
    });

    it('cerradasEnLaBase lee la base (sin caché) y devuelve el motivo de las cerradas', async () => {
      find.mockResolvedValue([
        { sessionId: ID.toUpperCase(), closeReason: 'replaced' },
      ]);
      const r = await control.cerradasEnLaBase([ID, OTRO_ID]);
      expect([...r]).toEqual([[ID, 'replaced']]);
      expect(redis.get).not.toHaveBeenCalled();
      expect(await control.cerradasEnLaBase([])).toEqual(new Map());
      expect(find).toHaveBeenCalledTimes(1);
    });
  });

  describe('caché', () => {
    it('la abierta se lee una vez de la base y después de Redis, con vigencia corta y NX', async () => {
      await control.evaluar(ID, 'u-ana', RequestSource.ADMIN_PANEL);
      await control.evaluar(ID, 'u-ana', RequestSource.ADMIN_PANEL);
      await control.evaluar(ID, 'u-ana', RequestSource.ADMIN_PANEL);

      expect(findOne).toHaveBeenCalledTimes(1);
      expect(redis.setexSiNoExiste).toHaveBeenCalledWith(
        claveDeSesion(ID),
        VIGENCIA_DE_ABIERTA_EN_CACHE_SEC,
        expect.any(String),
      );
    });

    it('la cerrada se cachea con vigencia larga', async () => {
      filas[0].closeReason = MotivoDeCierreDeSesion.LOGOUT;
      await control.evaluar(ID, 'u-ana', RequestSource.ADMIN_PANEL);
      expect(redis.datos.get(claveDeSesion(ID))?.ttl).toBe(
        VIGENCIA_DE_CERRADA_EN_CACHE_SEC,
      );
    });

    it('marcarCerradas pisa la abierta cacheada: el pedido siguiente ya es rechazado sin ir a la base', async () => {
      await control.evaluar(ID, 'u-ana', RequestSource.ADMIN_PANEL);
      await control.marcarCerradas(
        [
          {
            sessionId: ID,
            userId: 'u-ana',
            clientSource: RequestSource.ADMIN_PANEL,
          },
        ],
        MotivoDeCierreDeSesion.REPLACED,
      );

      expect(
        await control.evaluar(ID, 'u-ana', RequestSource.ADMIN_PANEL),
      ).toBe('SESSION_REPLACED');
      expect(findOne).toHaveBeenCalledTimes(1);
    });

    it('una lectura vieja de la base (abierta) no pisa la marca de cerrada que llegó en el medio', async () => {
      // La lectura de la base ve la sesión abierta; antes de que la guarde en
      // la caché, el reemplazo confirma y deja la marca de cerrada.
      findOne.mockImplementationOnce(async () => {
        const fila = { ...filas[0] };
        await control.marcarCerradas(
          [
            {
              sessionId: ID,
              userId: 'u-ana',
              clientSource: RequestSource.ADMIN_PANEL,
            },
          ],
          MotivoDeCierreDeSesion.REPLACED,
        );
        return fila;
      });
      await control.evaluar(ID, 'u-ana', RequestSource.ADMIN_PANEL);

      expect(
        await control.evaluar(ID, 'u-ana', RequestSource.ADMIN_PANEL),
      ).toBe('SESSION_REPLACED');
    });

    it('con Redis caído lee la base y no abre la puerta', async () => {
      redis.caido = true;
      expect(
        await control.evaluar(ID, 'u-ana', RequestSource.ADMIN_PANEL),
      ).toBeNull();
      filas[0].closeReason = MotivoDeCierreDeSesion.REPLACED;
      expect(
        await control.evaluar(ID, 'u-ana', RequestSource.ADMIN_PANEL),
      ).toBe('SESSION_REPLACED');
      expect(findOne).toHaveBeenCalledTimes(2);
      await expect(
        control.marcarCerradas(
          [
            {
              sessionId: ID,
              userId: 'u-ana',
              clientSource: RequestSource.ADMIN_PANEL,
            },
          ],
          MotivoDeCierreDeSesion.LOGOUT,
        ),
      ).resolves.toBeUndefined();
    });

    it('con la base caída (y sin caché) se propaga el error: no se deja pasar', async () => {
      findOne.mockRejectedValueOnce(new Error('base caída'));
      await expect(
        control.evaluar(ID, 'u-ana', RequestSource.ADMIN_PANEL),
      ).rejects.toThrow('base caída');
    });

    it('lo cacheado que no tiene la forma esperada se ignora y se va a la base', async () => {
      filas[0].closeReason = MotivoDeCierreDeSesion.REPLACED;
      for (const basura of [
        'no-json',
        'null',
        '{"userId":1}',
        `{"userId":"u-ana","clientSource":"otra-app","closeReason":null}`,
        `{"userId":"u-ana","clientSource":"panel-app","closeReason":"inventado"}`,
      ]) {
        redis.datos.set(claveDeSesion(ID), { valor: basura, ttl: 60 });
        expect(
          await control.evaluar(ID, 'u-ana', RequestSource.ADMIN_PANEL),
        ).toBe('SESSION_REPLACED');
      }
      expect(findOne).toHaveBeenCalledTimes(5);
    });

    it('la clave no depende de mayúsculas del uuid', () => {
      expect(claveDeSesion(ID.toUpperCase())).toBe(claveDeSesion(ID));
    });
  });
});
