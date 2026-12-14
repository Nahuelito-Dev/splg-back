import type { ModuloKey } from '../../platform/modules/catalogo-de-modulos';
import { ProcessName } from './process-catalog';

/**
 * Lo que el monitoreo necesita saber de cada proceso además del catálogo
 * (DISENO-OBSERVABILIDAD §4.1 y §6): a qué módulo de la plataforma pertenece,
 * si se puede correr a mano y si se puede pausar.
 */

/** El módulo de `catalogo-de-modulos.ts` de cada proceso; sin entrada = núcleo. */
export const MODULO_DEL_PROCESO: Readonly<
  Partial<Record<ProcessName, ModuloKey>>
> = {
  [ProcessName.DOCUMENT_READING]: 'document_reading',
  [ProcessName.DOCUMENT_READING_PROPOSALS]: 'document_reading',
  [ProcessName.ROUTE_PLANNING_PROPOSE]: 'route_planning',
  [ProcessName.ROUTE_PLANNING_CLOSE_DAYS]: 'route_planning',
  [ProcessName.ROUTE_SHEET_WATCH]: 'route_planning',
  [ProcessName.ROUTE_SERVICE_TIME_LEARN]: 'route_planning',
  [ProcessName.ROUTE_BATCH_BUILD]: 'route_batching',
  [ProcessName.ROUTE_BATCH_EXPIRY]: 'route_batching',
  [ProcessName.REPURCHASE_ANTICIPATE]: 'repurchase',
  [ProcessName.REPURCHASE_EXPIRY]: 'repurchase',
  [ProcessName.CYLINDER_RECOVERY]: 'cylinder_recovery',
  [ProcessName.FLEET_PLANNER_DAILY]: 'fleet_planner',
  [ProcessName.FLEET_PLANNER_EXPIRY]: 'fleet_planner',
  [ProcessName.VEHICLE_USAGE_FEED]: 'fleet_planner',
  [ProcessName.MP_PENDING_RECONCILIATION]: 'mercadopago',
  [ProcessName.MP_CANCELLED_RECONCILIATION]: 'mercadopago',
  [ProcessName.MP_RECONCILIATION_SYNC]: 'mercadopago',
  [ProcessName.ORDERS_EXPIRE_MP_UNPAID]: 'mercadopago',
  [ProcessName.CHAT_ATTACHMENT_SCAN]: 'chat',
  [ProcessName.CHAT_INACTIVITY_CLOSE]: 'chat',
  [ProcessName.CHAT_AUTO_ASSIGN]: 'chat',
  [ProcessName.ASSISTANT_AI_SWEEP]: 'assistant',
};

export function moduloDelProceso(proceso: ProcessName): ModuloKey | null {
  return MODULO_DEL_PROCESO[proceso] ?? null;
}

/**
 * Cómo se puede correr a mano (D-O5):
 *  - `empresa`: el proceso recorre las empresas con `EmpresasParaProceso`; se
 *    puede correr entero o reintentar una sola empresa.
 *  - `global`: sólo entero (barre todas las empresas por su cuenta).
 *  - `no`: el tic del despacho, los vencimientos, la vigilancia y las purgas.
 */
export type CorridaManual = 'global' | 'empresa' | 'no';

const CORRIDA_MANUAL: Readonly<Partial<Record<ProcessName, CorridaManual>>> = {
  [ProcessName.REPURCHASE_ANTICIPATE]: 'empresa',
  [ProcessName.CYLINDER_RECOVERY]: 'empresa',
  [ProcessName.FLEET_PLANNER_DAILY]: 'empresa',
  [ProcessName.ROUTE_BATCH_BUILD]: 'empresa',
  [ProcessName.ROUTE_PLANNING_PROPOSE]: 'empresa',
  [ProcessName.DOCUMENT_READING]: 'empresa',
  [ProcessName.FLEET_ALERTS]: 'global',
  [ProcessName.INSURANCE_ALERTS]: 'global',
  [ProcessName.FINE_DUE_ALERTS]: 'global',
  [ProcessName.STOCK_LOW_ALERT]: 'global',
  [ProcessName.MP_PENDING_RECONCILIATION]: 'global',
  [ProcessName.MP_CANCELLED_RECONCILIATION]: 'global',
  [ProcessName.MP_RECONCILIATION_SYNC]: 'global',
  [ProcessName.FINANCE_RECONCILIATION]: 'global',
  [ProcessName.STOCK_RECONCILIATION]: 'global',
  [ProcessName.PAYMENT_INBOX_PROCESS]: 'global',
  [ProcessName.S3_ORPHANS_RETRY]: 'global',
  [ProcessName.COMPANY_TRIAL_WATCH]: 'global',
  [ProcessName.INTEGRATION_PROBE]: 'global',
};

export function corridaManual(proceso: ProcessName): CorridaManual {
  return CORRIDA_MANUAL[proceso] ?? 'no';
}

/**
 * Los procesos que recorren las empresas con `EmpresasParaProceso`: sólo en
 * éstos existe el estado por empresa, la pausa de una empresa y el
 * cortacircuito. Un test de contrato lo compara con el código.
 */
export const RECORREN_EMPRESAS: ReadonlySet<ProcessName> = new Set([
  ProcessName.REPURCHASE_ANTICIPATE,
  ProcessName.CYLINDER_RECOVERY,
  ProcessName.FLEET_PLANNER_DAILY,
  ProcessName.ROUTE_BATCH_BUILD,
  ProcessName.ROUTE_PLANNING_PROPOSE,
  ProcessName.ROUTE_SERVICE_TIME_LEARN,
  ProcessName.DOCUMENT_READING,
  ProcessName.DOCUMENT_READING_PROPOSALS,
  ProcessName.DRIVER_CASH_ALERT,
]);

export function recorreEmpresas(proceso: ProcessName): boolean {
  return RECORREN_EMPRESAS.has(proceso);
}

/**
 * Los procesos de la propia plataforma no se pausan: sin vigilancia nadie se
 * entera de que algo dejó de correr, y sin purga el historial crece sin tope.
 */
const NO_PAUSABLES: ReadonlySet<ProcessName> = new Set([
  ProcessName.PROCESS_RUN_WATCH,
  ProcessName.PROCESS_RUN_PURGE,
  ProcessName.INTEGRATION_PURGE,
]);

export function esPausable(proceso: ProcessName): boolean {
  return !NO_PAUSABLES.has(proceso);
}

/**
 * El proceso que representa a cada módulo ante la empresa (tarjeta «Estado»,
 * §7.8): el que hace el trabajo del módulo, no sus vencimientos.
 */
export const PROCESO_PRINCIPAL_DEL_MODULO: Readonly<
  Partial<Record<ModuloKey, ProcessName>>
> = {
  repurchase: ProcessName.REPURCHASE_ANTICIPATE,
  cylinder_recovery: ProcessName.CYLINDER_RECOVERY,
  fleet_planner: ProcessName.FLEET_PLANNER_DAILY,
  route_batching: ProcessName.ROUTE_BATCH_BUILD,
  route_planning: ProcessName.ROUTE_PLANNING_PROPOSE,
  document_reading: ProcessName.DOCUMENT_READING,
};

const plural = (n: number, uno: string, varios: string): string =>
  `${n} ${n === 1 ? uno : varios}`;

/**
 * Traductores de contadores a texto de negocio (§7.8): lo que la empresa lee
 * en «Última actividad». Sin traductor, o si los contadores no dicen nada, va
 * sólo la hora.
 */
const RESUMENES: Readonly<
  Partial<Record<ProcessName, (c: Record<string, number>) => string | null>>
> = {
  [ProcessName.REPURCHASE_ANTICIPATE]: (c) =>
    c.invited > 0
      ? plural(c.invited, 'invitación enviada', 'invitaciones enviadas')
      : null,
  [ProcessName.CYLINDER_RECOVERY]: (c) => {
    const partes = [
      c.opened > 0 ? plural(c.opened, 'caso nuevo', 'casos nuevos') : null,
      c.notices > 0 ? plural(c.notices, 'aviso', 'avisos') : null,
      c.offers > 0
        ? plural(c.offers, 'oferta de retiro', 'ofertas de retiro')
        : null,
    ].filter((p): p is string => p !== null);
    return partes.length > 0 ? partes.join(', ') : null;
  },
  [ProcessName.FLEET_PLANNER_DAILY]: (c) =>
    c.proposals > 0
      ? plural(c.proposals, 'propuesta de taller', 'propuestas de taller')
      : null,
};

export function resumenParaLaEmpresa(
  proceso: ProcessName,
  counters: Record<string, number> | null,
): string | null {
  if (!counters) return null;
  return RESUMENES[proceso]?.(counters) ?? null;
}
