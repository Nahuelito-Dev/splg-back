import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { MODULOS } from '../../platform/modules/catalogo-de-modulos';
import { ProcessName } from './process-catalog';
import {
  corridaManual,
  esPausable,
  MODULO_DEL_PROCESO,
  moduloDelProceso,
  PROCESO_PRINCIPAL_DEL_MODULO,
  RECORREN_EMPRESAS,
  recorreEmpresas,
  resumenParaLaEmpresa,
} from './process-operation';

const RAIZ = join(__dirname, '..', '..');

function archivos(dir: string): string[] {
  return readdirSync(dir).flatMap((nombre) => {
    const ruta = join(dir, nombre);
    if (statSync(ruta).isDirectory()) return archivos(ruta);
    return ruta.endsWith('.ts') && !ruta.endsWith('.spec.ts') ? [ruta] : [];
  });
}

describe('operación de los procesos (DISENO-OBSERVABILIDAD §6, D-O4 y D-O5)', () => {
  it('contrato: RECORREN_EMPRESAS son exactamente los procesos que usan el recorrido por empresas en el código', () => {
    const enElCodigo = new Set<string>();
    for (const archivo of archivos(RAIZ)) {
      if (archivo.includes(`${join('process-run', '')}`)) continue;
      const texto = readFileSync(archivo, 'utf8');
      if (!texto.includes('.recorrer(')) continue;
      for (const m of texto.matchAll(/proceso:\s*ProcessName\.(\w+)/g)) {
        enElCodigo.add(ProcessName[m[1] as keyof typeof ProcessName]);
      }
    }
    expect([...enElCodigo].sort()).toEqual([...RECORREN_EMPRESAS].sort());
  });

  it('corrida manual: por empresa sólo en procesos que recorren empresas', () => {
    const porEmpresaSinRecorrido = Object.values(ProcessName).filter(
      (proceso) =>
        corridaManual(proceso) === 'empresa' && !recorreEmpresas(proceso),
    );
    expect(porEmpresaSinRecorrido).toEqual([]);
    expect(corridaManual(ProcessName.REPURCHASE_ANTICIPATE)).toBe('empresa');
    expect(corridaManual(ProcessName.FLEET_ALERTS)).toBe('global');
    // Lo que mueve plata o toca el despacho no se corre a mano.
    expect(corridaManual(ProcessName.DISPATCH_TICK)).toBe('no');
    expect(corridaManual(ProcessName.ORDERS_EXPIRE_MP_UNPAID)).toBe('no');
    expect(corridaManual(ProcessName.PROCESS_RUN_PURGE)).toBe('no');
  });

  it('todo se puede pausar menos la vigilancia y las depuraciones del propio monitor', () => {
    expect(Object.values(ProcessName).filter((p) => !esPausable(p))).toEqual([
      ProcessName.PROCESS_RUN_WATCH,
      ProcessName.PROCESS_RUN_PURGE,
      ProcessName.INTEGRATION_PURGE,
    ]);
  });

  it('el módulo de cada proceso es uno del catálogo; el principal de un módulo es de ese módulo y recorre empresas', () => {
    for (const modulo of Object.values(MODULO_DEL_PROCESO)) {
      expect(MODULOS).toContain(modulo);
    }
    for (const [modulo, proceso] of Object.entries(
      PROCESO_PRINCIPAL_DEL_MODULO,
    )) {
      expect(moduloDelProceso(proceso)).toBe(modulo);
      expect(recorreEmpresas(proceso)).toBe(true);
    }
    expect(moduloDelProceso(ProcessName.FLEET_ALERTS)).toBeNull();
  });

  describe('resumen para la empresa: en palabras del negocio, sin nombres técnicos', () => {
    it.each([
      [
        ProcessName.REPURCHASE_ANTICIPATE,
        { invited: 1 },
        '1 invitación enviada',
      ],
      [
        ProcessName.REPURCHASE_ANTICIPATE,
        { invited: 12 },
        '12 invitaciones enviadas',
      ],
      [
        ProcessName.CYLINDER_RECOVERY,
        { opened: 1, notices: 2, offers: 0 },
        '1 caso nuevo, 2 avisos',
      ],
      [ProcessName.CYLINDER_RECOVERY, { offers: 1 }, '1 oferta de retiro'],
      [
        ProcessName.FLEET_PLANNER_DAILY,
        { proposals: 3 },
        '3 propuestas de taller',
      ],
    ])('%s %j → %s', (proceso, counters, esperado) => {
      expect(resumenParaLaEmpresa(proceso, counters)).toBe(esperado);
    });

    it('sin contadores, sin trabajo o sin traductor: nada', () => {
      expect(
        resumenParaLaEmpresa(ProcessName.REPURCHASE_ANTICIPATE, null),
      ).toBeNull();
      expect(
        resumenParaLaEmpresa(ProcessName.REPURCHASE_ANTICIPATE, { invited: 0 }),
      ).toBeNull();
      expect(
        resumenParaLaEmpresa(ProcessName.ROUTE_BATCH_BUILD, { processed: 4 }),
      ).toBeNull();
    });
  });
});
