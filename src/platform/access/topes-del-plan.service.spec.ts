import type { EntityManager } from 'typeorm';
import { RoleType } from '../../common/constants/role-type.enum';
import type { LimitesDelPlan } from '../modules/entities/platform-plan.entity';
import type { AccesoDeLaEmpresa } from './acceso-de-la-empresa.service';
import { TopesDelPlanService } from './topes-del-plan.service';

const D = '3f1c5a52-6a3e-4d6c-9a0e-2f7b6a1d9c11';

const limites = (parcial: Partial<LimitesDelPlan>): LimitesDelPlan => ({
  maxDrivers: null,
  maxAdmins: null,
  maxOrdersMonth: null,
  documentReadingUsdMonth: null,
  ...parcial,
});

describe('TopesDelPlanService', () => {
  let activos: number;
  let manager: { query: jest.Mock };
  let acceso: { calcular: jest.Mock };
  let service: TopesDelPlanService;

  beforeEach(() => {
    activos = 0;
    manager = {
      query: jest.fn((sql: string) =>
        Promise.resolve(
          sql.includes('count(*)') ? [{ n: String(activos) }] : [],
        ),
      ),
    };
    acceso = {
      calcular: jest.fn().mockResolvedValue({ limites: limites({}) }),
    };
    service = new TopesDelPlanService(acceso as unknown as AccesoDeLaEmpresa);
  });

  const conTope = (parcial: Partial<LimitesDelPlan>): void => {
    acceso.calcular.mockResolvedValue({ limites: limites(parcial) });
  };
  const asegurar = (rol: RoleType.DELIVERY | RoleType.ADMIN) =>
    service.asegurarLugar(manager as unknown as EntityManager, D, rol);

  it('sin tope (null) no cuenta nada y deja pasar', async () => {
    activos = 999;
    await expect(asegurar(RoleType.DELIVERY)).resolves.toBeUndefined();
    expect(manager.query).toHaveBeenCalledTimes(1);
  });

  it('toma el lock de la empresa ANTES de contar', async () => {
    conTope({ maxDrivers: 3 });
    await asegurar(RoleType.DELIVERY);
    const [lock, conteo] = manager.query.mock.calls as [string, unknown[]][];
    expect(lock[0]).toContain('pg_advisory_xact_lock');
    expect(lock[1]).toEqual([`plan-tope:${D}:delivery`]);
    expect(conteo[0]).toContain('count(*)');
  });

  it('con un lugar libre pasa; con el tope alcanzado: 409 PLAN_LIMIT_REACHED en castellano', async () => {
    conTope({ maxDrivers: 2 });
    activos = 1;
    await expect(asegurar(RoleType.DELIVERY)).resolves.toBeUndefined();
    activos = 2;
    await expect(asegurar(RoleType.DELIVERY)).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'PLAN_LIMIT_REACHED',
        message: expect.stringContaining('máximo de choferes') as string,
      },
    });
  });

  it('el tope de choferes y el de administradores son independientes', async () => {
    conTope({ maxDrivers: 5, maxAdmins: 1 });
    activos = 1;
    await expect(asegurar(RoleType.DELIVERY)).resolves.toBeUndefined();
    await expect(asegurar(RoleType.ADMIN)).rejects.toMatchObject({
      response: { code: 'PLAN_LIMIT_REACHED' },
    });
  });

  it('un tope de 0 no deja sumar a nadie', async () => {
    conTope({ maxAdmins: 0 });
    await expect(asegurar(RoleType.ADMIN)).rejects.toMatchObject({
      status: 409,
    });
  });

  it('lee el plan sin caché: un tope recién cambiado rige ya', async () => {
    await asegurar(RoleType.DELIVERY);
    expect(acceso.calcular).toHaveBeenCalledWith(D);
  });

  describe('concurrencia: dos altas a la vez con un solo lugar libre', () => {
    /**
     * Una base falsa con lo único que importa del lock: `pg_advisory_xact_lock`
     * deja pasar de a uno por clave y se libera al terminar la transacción.
     * El conteo ve lo que ya se confirmó.
     */
    function baseConLock() {
      let confirmados = 1; // tope 2: queda un lugar
      let tomado = false;
      const espera: Array<() => void> = [];
      const liberar = (): void => {
        const siguiente = espera.shift();
        if (siguiente) siguiente();
        else tomado = false;
      };
      const transaccion = async (alta: (m: EntityManager) => Promise<void>) => {
        const m = {
          query: async (sql: string): Promise<unknown[]> => {
            if (sql.includes('pg_advisory_xact_lock')) {
              if (tomado) await new Promise<void>((r) => espera.push(r));
              else tomado = true;
              return [];
            }
            // Lee lo confirmado AHORA y cede el turno antes de responder: sin
            // lock, la otra alta lee lo mismo (todavía no se confirmó nada).
            const visto = confirmados;
            await new Promise((r) => setImmediate(r));
            return [{ n: String(visto) }];
          },
        } as unknown as EntityManager;
        try {
          await alta(m);
          confirmados += 1; // el insert se confirma antes de soltar el lock
        } finally {
          liberar();
        }
      };
      return { transaccion, confirmados: () => confirmados };
    }

    it('una entra y la otra recibe 409 PLAN_LIMIT_REACHED', async () => {
      conTope({ maxDrivers: 2 });
      const base = baseConLock();
      const alta = () =>
        base.transaccion((m) => service.asegurarLugar(m, D, RoleType.DELIVERY));

      const resultados = await Promise.allSettled([alta(), alta()]);

      expect(resultados.map((r) => r.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      const rechazada = resultados.find((r) => r.status === 'rejected');
      expect(rechazada).toMatchObject({
        reason: { response: { code: 'PLAN_LIMIT_REACHED' } },
      });
      expect(base.confirmados()).toBe(2);
    });
  });
});
