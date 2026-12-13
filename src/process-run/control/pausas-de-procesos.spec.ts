import { IsNull, type Repository } from 'typeorm';
import { ProcessName } from '../domain/process-catalog';
import type { ProcessControl } from './entities/process-control.entity';
import { PausasDeProcesos } from './pausas-de-procesos';

const AHORA = new Date('2026-12-02T12:00:00Z');

const control = (
  process: ProcessName,
  distributorId: string | null,
  pausedUntil: Date | null = null,
) =>
  ({
    controlId: `${process}:${distributorId ?? 'global'}`,
    process,
    distributorId,
    paused: true,
    reason: 'Mantenimiento del proveedor',
    publicMessage: null,
    pausedUntil,
    updatedBy: 'user-1',
    updatedAt: AHORA,
  }) as ProcessControl;

function armar(filas: ProcessControl[]) {
  const find = jest.fn().mockResolvedValue(filas);
  const pausas = new PausasDeProcesos({
    find,
  } as unknown as Repository<ProcessControl>);
  return { pausas, find };
}

describe('PausasDeProcesos (DISENO-OBSERVABILIDAD §5.3)', () => {
  it('distingue la pausa del proceso entero de la de una empresa', async () => {
    const { pausas } = armar([
      control(ProcessName.REPURCHASE_ANTICIPATE, null),
      control(ProcessName.CYLINDER_RECOVERY, 'A'),
      control(ProcessName.CYLINDER_RECOVERY, 'B'),
    ]);
    expect(
      await pausas.delProceso(ProcessName.REPURCHASE_ANTICIPATE, AHORA),
    ).toMatchObject({ distributorId: null });
    expect(
      await pausas.delProceso(ProcessName.CYLINDER_RECOVERY, AHORA),
    ).toBeNull();
    expect([
      ...(await pausas.empresasEnPausa(ProcessName.CYLINDER_RECOVERY, AHORA)),
    ]).toEqual(['A', 'B']);
    expect(
      await pausas.deLaEmpresa(ProcessName.CYLINDER_RECOVERY, 'A', AHORA),
    ).toMatchObject({ distributorId: 'A' });
    expect(
      await pausas.deLaEmpresa(ProcessName.CYLINDER_RECOVERY, 'C', AHORA),
    ).toBeNull();
  });

  it('una pausa vencida no rige (sin esperar a que nadie la borre)', async () => {
    const { pausas } = armar([
      control(ProcessName.FLEET_ALERTS, null, new Date(AHORA.getTime() - 1)),
      control(
        ProcessName.STOCK_LOW_ALERT,
        null,
        new Date(AHORA.getTime() + 60_000),
      ),
    ]);
    expect(await pausas.delProceso(ProcessName.FLEET_ALERTS, AHORA)).toBeNull();
    expect(
      await pausas.delProceso(ProcessName.STOCK_LOW_ALERT, AHORA),
    ).not.toBeNull();
  });

  it('lee la base una vez cada 5 segundos y de nuevo al invalidar', async () => {
    const { pausas, find } = armar([]);
    await pausas.vigentes(AHORA);
    await pausas.vigentes(new Date(AHORA.getTime() + 4_999));
    expect(find).toHaveBeenCalledTimes(1);
    await pausas.vigentes(new Date(AHORA.getTime() + 5_000));
    expect(find).toHaveBeenCalledTimes(2);
    pausas.invalidar();
    await pausas.vigentes(new Date(AHORA.getTime() + 5_001));
    expect(find).toHaveBeenCalledTimes(3);
  });

  it('si no se pueden leer, no hay pausas: el control no frena un proceso por su propia falla', async () => {
    const find = jest.fn().mockRejectedValue(new Error('base caída'));
    const pausas = new PausasDeProcesos({
      find,
    } as unknown as Repository<ProcessControl>);
    expect(await pausas.vigentes(AHORA)).toEqual([]);
    expect(
      await pausas.delProceso(ProcessName.REPURCHASE_ANTICIPATE, AHORA),
    ).toBeNull();
  });

  describe('empresaEnPausaEnLaBase: la pausa de una empresa sin la memoria', () => {
    /**
     * La primera lectura (`find` de la memoria) no trae nada; la relectura por
     * empresa devuelve `fila`.
     */
    function conFila(fila: ProcessControl | null | Error) {
      const find = jest.fn();
      if (fila instanceof Error) find.mockRejectedValue(fila);
      else find.mockResolvedValueOnce([]).mockResolvedValue(fila ? [fila] : []);
      const pausas = new PausasDeProcesos({
        find,
      } as unknown as Repository<ProcessControl>);
      return { pausas, find };
    }

    it('va a la base aunque la memoria diga que no hay pausa', async () => {
      const { pausas, find } = conFila(
        control(ProcessName.CYLINDER_RECOVERY, 'A'),
      );
      expect(
        await pausas.empresasEnPausa(ProcessName.CYLINDER_RECOVERY, AHORA),
      ).toEqual(new Set());
      expect(
        await pausas.empresaEnPausaEnLaBase(
          ProcessName.CYLINDER_RECOVERY,
          'A',
          AHORA,
        ),
      ).toBe(true);
      expect(find).toHaveBeenLastCalledWith({
        where: [
          {
            paused: true,
            process: ProcessName.CYLINDER_RECOVERY,
            distributorId: 'A',
          },
          {
            paused: true,
            process: ProcessName.CYLINDER_RECOVERY,
            distributorId: IsNull(),
          },
        ],
      });
    });

    it('la pausa del proceso entero también frena a la empresa, aunque la memoria no la tenga', async () => {
      const { pausas } = conFila(control(ProcessName.CYLINDER_RECOVERY, null));
      expect(
        await pausas.delProceso(ProcessName.CYLINDER_RECOVERY, AHORA),
      ).toBeNull();
      expect(
        await pausas.empresaEnPausaEnLaBase(
          ProcessName.CYLINDER_RECOVERY,
          'A',
          AHORA,
        ),
      ).toBe(true);
    });

    it('sin fila, o con la pausa vencida, no hay pausa', async () => {
      expect(
        await conFila(null).pausas.empresaEnPausaEnLaBase(
          ProcessName.CYLINDER_RECOVERY,
          'A',
          AHORA,
        ),
      ).toBe(false);
      expect(
        await conFila(
          control(ProcessName.CYLINDER_RECOVERY, 'A', AHORA),
        ).pausas.empresaEnPausaEnLaBase(
          ProcessName.CYLINDER_RECOVERY,
          'A',
          AHORA,
        ),
      ).toBe(false);
    });

    it('si la base no responde, se toma como pausada (falla cerrada)', async () => {
      expect(
        await conFila(new Error('base caída')).pausas.empresaEnPausaEnLaBase(
          ProcessName.CYLINDER_RECOVERY,
          'A',
          AHORA,
        ),
      ).toBe(true);
    });
  });
});
