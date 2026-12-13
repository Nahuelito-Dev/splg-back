import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { DistributorService } from '../distributor/distributor.service';
import type {
  AccesoDeLaEmpresa,
  AccesoVigente,
} from '../platform/access/acceso-de-la-empresa.service';
import type { ModuloKey } from '../platform/modules/catalogo-de-modulos';
import type { RedisService } from '../redis/redis.service';
import type { PausasDeProcesos } from './control/pausas-de-procesos';
import { ProcessName } from './domain/process-catalog';
import { EmpresasParaProceso } from './empresas-para-proceso';
import {
  conCorridaManual,
  dentroDeCorrida,
  nuevaCorrida,
  type CorridaEnCurso,
} from './process-run.context';
import { RedisEnMemoria } from './testing/empresas-de-prueba';

/**
 * Lo que el recorrido deja anotado de cada empresa (monitor O2), la pausa por
 * empresa y el reintento de una sola (monitor O3).
 */
describe('EmpresasParaProceso: fila por empresa, pausa y reintento (DISENO-OBSERVABILIDAD §5.2–§5.3)', () => {
  let redis: RedisEnMemoria;
  let enPausa: Set<string>;
  let sinModulo: Set<string>;
  let pausas: {
    empresasEnPausa: jest.Mock;
    empresaEnPausaEnLaBase: jest.Mock;
  };
  let empresas: EmpresasParaProceso;
  let corrida: CorridaEnCurso;
  let reloj: number;

  const opciones = {
    proceso: ProcessName.REPURCHASE_ANTICIPATE,
    modulo: 'repurchase' as const,
  };
  const ahora = () => reloj;
  const fila = (id: string) =>
    corrida.porEmpresa.filter((f) => f.distributorId === id).at(-1);

  /** Un tic: corrida nueva con el mismo Redis (el cortacircuito persiste). */
  const tic = <T>(fn: (id: string) => Promise<T>) => {
    corrida = nuevaCorrida(opciones.proceso);
    return dentroDeCorrida(corrida, () =>
      empresas.recorrer(opciones, (id) => fn(id), ahora),
    );
  };

  beforeEach(() => {
    reloj = Date.parse('2026-12-02T12:00:00Z');
    redis = new RedisEnMemoria();
    enPausa = new Set();
    sinModulo = new Set();
    pausas = {
      empresasEnPausa: jest.fn(() => Promise.resolve(new Set(enPausa))),
      empresaEnPausaEnLaBase: jest.fn((_proceso: ProcessName, id: string) =>
        Promise.resolve(enPausa.has(id)),
      ),
    };
    const leer = (id: string): Promise<AccesoVigente> =>
      Promise.resolve({
        distributorId: id,
        nivel: 'full',
        aceptaPedidos: true,
        modulos: new Set<ModuloKey>(sinModulo.has(id) ? [] : ['repurchase']),
        limites: {
          maxDrivers: null,
          maxAdmins: null,
          maxOrdersMonth: null,
          documentReadingUsdMonth: null,
        },
        motivo: null,
        planCode: 'full',
      });
    empresas = new EmpresasParaProceso(
      {
        findAll: () =>
          Promise.resolve([
            { distributorId: 'A', name: 'Empresa A' },
            { distributorId: 'B', name: 'Empresa B' },
          ]),
      } as unknown as DistributorService,
      { vigente: leer, calcular: leer } as unknown as AccesoDeLaEmpresa,
      redis as unknown as RedisService,
      { emit: jest.fn() } as unknown as EventEmitter2,
      pausas as unknown as PausasDeProcesos,
    );
  });

  it('A falla y B devuelve { invited: 2 }: una fila por empresa con su estado, error y contadores', async () => {
    await tic((id) =>
      id === 'A'
        ? Promise.reject(new Error('sin conexión con el proveedor'))
        : Promise.resolve({ invited: 2 }),
    );
    expect(corrida.porEmpresa).toHaveLength(2);
    expect(fila('A')).toMatchObject({
      estado: 'failed',
      error: 'sin conexión con el proveedor',
      actividad: false,
    });
    expect(fila('A')?.durationMs).toEqual(expect.any(Number));
    expect(fila('B')).toMatchObject({
      estado: 'ok',
      counters: { invited: 2 },
      error: null,
      actividad: true,
      recuperada: false,
    });
    expect(corrida.companies).toMatchObject({ ok: 1, failed: 1 });
  });

  it('lo que el proceso cuenta con `contar` queda en la fila y se suma', async () => {
    corrida = nuevaCorrida(opciones.proceso);
    await dentroDeCorrida(corrida, () =>
      empresas.recorrer(opciones, (id, empresa) => {
        empresa.contar({ invited: 1 });
        empresa.contar({ invited: 2, NaN: Number.NaN });
        return Promise.resolve(id);
      }),
    );
    expect(fila('A')).toMatchObject({
      estado: 'ok',
      counters: { invited: 3 },
      actividad: true,
    });
  });

  it('una empresa sin nada que hacer queda ok y sin actividad; con errores contados, partial', async () => {
    await tic((id) => Promise.resolve(id === 'A' ? { errors: 1 } : 0));
    expect(fila('A')).toMatchObject({ estado: 'partial', actividad: false });
    expect(fila('B')).toMatchObject({ estado: 'ok', actividad: false });
  });

  it('la salteada por módulo no deja fila', async () => {
    sinModulo.add('A');
    await tic(() => Promise.resolve(1));
    expect(corrida.porEmpresa.map((f) => f.distributorId)).toEqual(['B']);
  });

  it('tres fallas seguidas de A: la fila trae hasta cuándo queda abierto el cortacircuito y el tic siguiente la anota circuit_open', async () => {
    const falla = (id: string) =>
      id === 'A' ? Promise.reject(new Error('roto')) : Promise.resolve(1);
    await tic(falla);
    expect(fila('A')?.circuitOpenUntil).toBeNull();
    await tic(falla);
    await tic(falla);
    expect(fila('A')).toMatchObject({
      estado: 'failed',
      circuitOpenUntil: new Date(reloj + EmpresasParaProceso.ESPERA_BASE_MS),
    });

    const fn = jest.fn(falla);
    await tic(fn);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fila('A')).toMatchObject({
      estado: 'circuit_open',
      durationMs: null,
      circuitOpenUntil: new Date(reloj + EmpresasParaProceso.ESPERA_BASE_MS),
    });
    expect(fila('B')).toMatchObject({ estado: 'ok' });
  });

  it('la corrida buena después de fallas queda marcada como recuperada', async () => {
    await tic((id) =>
      id === 'A' ? Promise.reject(new Error('roto')) : Promise.resolve(1),
    );
    await tic(() => Promise.resolve(1));
    expect(fila('A')).toMatchObject({ estado: 'ok', recuperada: true });
    expect(fila('B')).toMatchObject({ estado: 'ok', recuperada: false });
  });

  describe('pausa por empresa', () => {
    it('A en pausa: no corre y queda paused; B corre', async () => {
      enPausa.add('A');
      const fn = jest.fn((id: string) => Promise.resolve(id));
      const r = await tic(fn);
      expect(fn).toHaveBeenCalledTimes(1);
      expect(fn).toHaveBeenCalledWith('B');
      expect(r.empresas).toEqual(
        expect.arrayContaining([
          { distributorId: 'A', estado: 'paused' },
          { distributorId: 'B', estado: 'ok', valor: 'B' },
        ]),
      );
      expect(fila('A')).toMatchObject({ estado: 'paused', durationMs: null });
      expect(corrida.companies).toMatchObject({ paused: 1, ok: 1 });
      expect(pausas.empresasEnPausa).toHaveBeenCalledWith(
        opciones.proceso,
        new Date(reloj),
      );
    });

    it('la pausa no cuenta como falla ni abre el cortacircuito', async () => {
      enPausa.add('A');
      for (let i = 0; i < 4; i++) await tic(() => Promise.resolve(1));
      expect(redis.valores.size).toBe(0);
      expect(corrida.errors).toBe(0);
    });

    it('una empresa en pausa sin el módulo se saltea: no figura como pausada', async () => {
      enPausa.add('A');
      sinModulo.add('A');
      const r = await tic(() => Promise.resolve(1));
      expect(r.salteadas).toBe(1);
      expect(fila('A')).toBeUndefined();
    });

    it('una pausa puesta a mitad de la corrida rige para la empresa que todavía no corrió', async () => {
      const fn = jest.fn((id: string) => {
        if (id === 'A') enPausa.add('B');
        return Promise.resolve(id);
      });
      corrida = nuevaCorrida(opciones.proceso);
      const r = await dentroDeCorrida(corrida, () =>
        empresas.recorrer({ ...opciones, concurrencia: 1 }, fn, ahora),
      );
      expect(fn).toHaveBeenCalledTimes(1);
      expect(fn).toHaveBeenCalledWith('A', expect.anything());
      expect(r.empresas).toEqual([
        { distributorId: 'A', estado: 'ok', valor: 'A' },
        { distributorId: 'B', estado: 'paused' },
      ]);
      expect(fila('B')).toMatchObject({ estado: 'paused', durationMs: null });
      expect(pausas.empresaEnPausaEnLaBase).toHaveBeenCalledWith(
        opciones.proceso,
        'B',
        new Date(reloj),
      );
      expect(redis.valores.size).toBe(0);
    });

    it('al reanudar vuelve a correr', async () => {
      enPausa.add('A');
      await tic(() => Promise.resolve(1));
      enPausa.clear();
      const fn = jest.fn(() => Promise.resolve(1));
      await tic(fn);
      expect(fn).toHaveBeenCalledTimes(2);
      expect(fila('A')).toMatchObject({ estado: 'ok' });
    });
  });

  describe('reintento de una empresa pedido a mano', () => {
    const manual = <T>(distributorId: string, fn: (id: string) => Promise<T>) =>
      conCorridaManual(
        { runId: 'run-1', requestedBy: 'user-1', distributorId },
        () => tic(fn),
      );

    it('corre sólo esa empresa', async () => {
      const fn = jest.fn((id: string) => Promise.resolve(id));
      const r = await manual('A', fn);
      expect(fn).toHaveBeenCalledTimes(1);
      expect(fn).toHaveBeenCalledWith('A');
      expect(r.empresas).toEqual([
        { distributorId: 'A', estado: 'ok', valor: 'A' },
      ]);
      expect(corrida.porEmpresa.map((f) => f.distributorId)).toEqual(['A']);
    });

    it('con el cortacircuito abierto corre igual y, si sale bien, lo cierra', async () => {
      const clave = EmpresasParaProceso.claveDelCircuito(opciones.proceso, 'A');
      redis.valores.set(
        clave,
        JSON.stringify({ fallas: 3, hasta: reloj + 60_000 }),
      );
      const fn = jest.fn(() => Promise.resolve(1));
      await manual('A', fn);
      expect(fn).toHaveBeenCalledTimes(1);
      expect(redis.valores.has(clave)).toBe(false);
      expect(fila('A')).toMatchObject({ estado: 'ok', recuperada: true });
    });

    it('si vuelve a fallar, el cortacircuito sigue contando', async () => {
      const clave = EmpresasParaProceso.claveDelCircuito(opciones.proceso, 'A');
      redis.valores.set(
        clave,
        JSON.stringify({ fallas: 3, hasta: reloj + 60_000 }),
      );
      await manual('A', () => Promise.reject(new Error('sigue roto')));
      expect(JSON.parse(redis.valores.get(clave) ?? '{}')).toMatchObject({
        fallas: 4,
        hasta: reloj + 2 * EmpresasParaProceso.ESPERA_BASE_MS,
      });
      expect(fila('A')).toMatchObject({ estado: 'failed' });
    });

    it('una empresa sin el módulo no corre aunque se pida a mano', async () => {
      sinModulo.add('A');
      const fn = jest.fn(() => Promise.resolve(1));
      const r = await manual('A', fn);
      expect(fn).not.toHaveBeenCalled();
      expect(r.salteadas).toBe(1);
    });
  });

  it('sin el control de pausas (specs de los crons) el recorrido corre igual', async () => {
    const suelto = new EmpresasParaProceso(
      {
        findAll: () => Promise.resolve([{ distributorId: 'A' }]),
      } as unknown as DistributorService,
      {
        vigente: () =>
          Promise.resolve({ nivel: 'full', modulos: new Set(['repurchase']) }),
      } as unknown as AccesoDeLaEmpresa,
      redis as unknown as RedisService,
      { emit: jest.fn() } as unknown as EventEmitter2,
    );
    const r = await suelto.recorrer(opciones, () => Promise.resolve(1));
    expect(r.empresas).toHaveLength(1);
  });
});
