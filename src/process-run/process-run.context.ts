import { AsyncLocalStorage } from 'async_hooks';
import { errorMessage } from '../common/errors/error-message';
import { reportarErrorAtrapado } from '../common/sentry/reportar-a-sentry';
import { RunTrigger } from './domain/process-catalog';

/** Lo que una corrida en curso le cuenta al registrador sin cambiar lo que devuelve. */
export interface CorridaEnCurso {
  /** El proceso que corre (`ProcessName`), para etiquetar lo que se manda a Sentry. */
  proceso: string | null;
  /** La empresa de la corrida, si es por empresa. */
  distributorId: string | null;
  /** La corrida no hizo nada porque otra instancia tenía el cerrojo. */
  skipped: boolean;
  /** Errores atrapados dentro de la corrida (el proceso sigue). */
  errors: number;
  /** Un error que cortó la corrida entera, atrapado por el propio proceso. */
  fatal: string | null;
  lastError: string | null;
  /**
   * Cuántas empresas terminaron en cada estado cuando el proceso las recorre con
   * `EmpresasParaProceso` (`{ ok: 7, failed: 1, skipped: 3, … }`); `null` si
   * el proceso no recorre empresas.
   */
  companies: Record<string, number> | null;
  /**
   * Los elementos que el proceso recorre (un ticket, un chat, un día, un
   * lote, una empresa) con su clave: los que fallaron en esta corrida (con
   * el error) y los que salieron bien. Con eso `RachasDeFallas` lleva cuántas
   * corridas seguidas lleva fallando cada uno.
   */
  elementos: {
    fallidos: Map<string, string>;
    bien: Set<string>;
  };
  /**
   * La corrida no hizo nada porque el proceso está en pausa
   * (`process_control`): se cierra `skipped` con `counters.paused = 1`.
   */
  paused: boolean;
  /**
   * La corrida anduvo bien pero no había nada para hacer: se cierra `skipped`
   * con `counters.idle = 1`. A diferencia del cerrojo tomado por otra instancia
   * o de la pausa, prueba que el proceso está sano.
   */
  idle: boolean;
  /**
   * Lo que pasó con cada empresa que el proceso recorrió (O2): el registrador
   * lo vuelca a `process_run_company` y a `process_company_state` después de
   * cerrar la corrida, fuera del camino del proceso.
   */
  porEmpresa: FilaPorEmpresa[];
}

/** Estado de una empresa en una corrida (`process_company_status` en la base). */
export type EstadoDeEmpresaEnCorrida =
  | 'ok'
  | 'partial'
  | 'failed'
  | 'timeout'
  | 'locked'
  | 'circuit_open'
  | 'paused';

/** Lo que `EmpresasParaProceso` anota de cada empresa (nunca las salteadas por módulo o estado). */
export interface FilaPorEmpresa {
  distributorId: string;
  estado: EstadoDeEmpresaEnCorrida;
  startedAt: Date;
  /** `null` si no corrió (`paused`, `circuit_open`, `locked`). */
  durationMs: number | null;
  counters: Record<string, number>;
  /** Ya saneado. */
  error: string | null;
  /** Hasta cuándo queda abierto el cortacircuito; `null` si no lo está. */
  circuitOpenUntil: Date | null;
  /** La empresa hizo trabajo de verdad (no «no le tocaba»). */
  actividad: boolean;
  /** Venía fallando y esta vez salió bien. */
  recuperada: boolean;
}

/** Los estados por empresa que suma `companies`, siempre presentes en el resumen. */
export const ESTADOS_DE_EMPRESA = [
  'ok',
  'failed',
  'timeout',
  'locked',
  'circuit_open',
  'paused',
  'skipped',
] as const;

/** Una corrida pedida a mano desde el panel de plataforma (O3). */
export interface PedidoManual {
  /** El id que ya se le respondió a quien la pidió (202). */
  runId: string;
  requestedBy: string;
  /** Reintento de una sola empresa; `null` = el proceso entero. */
  distributorId: string | null;
  /** La primera corrida registrada toma el `runId`; una anidada genera el suyo. */
  tomado: boolean;
}

interface Disparo {
  origen: RunTrigger;
  manual: PedidoManual | null;
}

const corrida = new AsyncLocalStorage<CorridaEnCurso>();
const disparo = new AsyncLocalStorage<Disparo>();

export function nuevaCorrida(
  proceso: string | null = null,
  distributorId: string | null = null,
): CorridaEnCurso {
  return {
    proceso,
    distributorId,
    skipped: false,
    errors: 0,
    fatal: null,
    lastError: null,
    companies: null,
    elementos: { fallidos: new Map(), bien: new Set() },
    paused: false,
    idle: false,
    porEmpresa: [],
  };
}

export function dentroDeCorrida<T>(estado: CorridaEnCurso, fn: () => T): T {
  return corrida.run(estado, fn);
}

/** Los helpers de cerrojo avisan que esta corrida no hizo nada por no tenerlo. Fuera de una corrida registrada no hace nada. */
export function marcarSaltada(): void {
  const actual = corrida.getStore();
  if (actual) actual.skipped = true;
}

/**
 * La corrida terminó bien pero no había trabajo (ninguna empresa para recorrer,
 * nada vencido): se cierra `skipped` con `counters.idle = 1`. No usar para el
 * cerrojo tomado por otra instancia ni para un proveedor no disponible.
 */
export function marcarSinTrabajo(): void {
  const actual = corrida.getStore();
  if (!actual) return;
  actual.skipped = true;
  actual.idle = true;
}

/**
 * Un proceso que atrapa su error (y lo loguea) avisa al registrador. `fatal`:
 * la corrida entera quedó cortada (`failed`); si no, falló una parte y el resto
 * siguió (`partial`). El error también va a Sentry, con el proceso como tag
 * (dentro o fuera de una corrida registrada), salvo que en HTTP sea un 4xx o
 * que el mismo error ya haya salido hace menos de 10 minutos.
 */
export function registrarErrorAtrapado(error: unknown, fatal = false): void {
  const actual = corrida.getStore();
  reportarErrorAtrapado(error, {
    proceso: actual?.proceso ?? null,
    distribuidora: actual?.distributorId ?? null,
    fatal,
  });
  if (!actual) return;
  const mensaje = errorMessage(error);
  actual.errors += 1;
  actual.lastError = mensaje;
  if (fatal) actual.fatal = mensaje;
}

/**
 * Falló un elemento de los que recorre el proceso (el resto sigue): cuenta
 * como error atrapado (la corrida queda `partial`) y suma a la racha de ese
 * elemento. A las 3 corridas seguidas fallando, `RachasDeFallas` avisa una
 * vez a la plataforma. `elemento` es una clave estable (`ticket:<id>`).
 */
export function registrarFallaDeElemento(
  elemento: string,
  error: unknown,
): void {
  registrarErrorAtrapado(error);
  corrida.getStore()?.elementos.fallidos.set(elemento, errorMessage(error));
}

/** El elemento salió bien: si venía fallando, su racha se corta. */
export function registrarElementoBien(elemento: string): void {
  corrida.getStore()?.elementos.bien.add(elemento);
}

/**
 * `EmpresasParaProceso` suma lo que pasó con cada empresa en la corrida en
 * curso (si el proceso recorre empresas más de una vez, se acumula). Fuera de
 * una corrida registrada no hace nada.
 */
export function anotarEmpresas(resumen: Record<string, number>): void {
  const actual = corrida.getStore();
  if (!actual) return;
  const total: Record<string, number> =
    actual.companies ??
    Object.fromEntries(ESTADOS_DE_EMPRESA.map((e) => [e, 0]));
  for (const [estado, cuantas] of Object.entries(resumen)) {
    total[estado] = (total[estado] ?? 0) + cuantas;
  }
  actual.companies = total;
}

/** Cuántos errores atrapó la corrida en curso hasta ahora (0 fuera de una corrida registrada). */
export function erroresAtrapados(): number {
  return corrida.getStore()?.errors ?? 0;
}

/**
 * `EmpresasParaProceso` anota lo que pasó con una empresa. No escribe nada:
 * queda en memoria hasta que el registrador cierra la corrida. Fuera de una
 * corrida registrada no hace nada.
 */
export function anotarEmpresa(fila: FilaPorEmpresa): void {
  corrida.getStore()?.porEmpresa.push(fila);
}

/** El proceso está en pausa: la corrida no hace nada y se cierra `skipped` con `paused`. */
export function marcarPausada(): void {
  const actual = corrida.getStore();
  if (!actual) return;
  actual.skipped = true;
  actual.paused = true;
}

/** Ejecuta `fn` marcando que no la disparó el cron (p. ej. el webhook que adelanta el procesamiento). */
export function conDisparo<T>(origen: RunTrigger, fn: () => T): T {
  return disparo.run({ origen, manual: null }, fn);
}

/** Ejecuta `fn` como corrida pedida a mano (`trigger_source = manual`). */
export function conCorridaManual<T>(
  pedido: Omit<PedidoManual, 'tomado'>,
  fn: () => T,
): T {
  return disparo.run(
    { origen: RunTrigger.MANUAL, manual: { ...pedido, tomado: false } },
    fn,
  );
}

export function disparoActual(): RunTrigger {
  return disparo.getStore()?.origen ?? RunTrigger.CRON;
}

/** El pedido manual en curso, si la corrida la pidió alguien desde el panel. */
export function pedidoManual(): PedidoManual | null {
  return disparo.getStore()?.manual ?? null;
}

/**
 * La corrida la pidió alguien a mano: los procesos de una vez por día saltean
 * su «¿le toca a esta hora?» (quien la pide quiere que corra ahora).
 */
export function esCorridaManual(): boolean {
  return pedidoManual() !== null;
}
