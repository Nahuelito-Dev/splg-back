import { ConfigurableProcess } from '../entities/module-config.entity';
import { ESQUEMAS, type ProcesoAutomatico } from '../process-config';
import {
  FRECUENCIAS_POR_DEFECTO,
  MAXIMO_SEGUNDOS,
  TIC_SEGUNDOS,
  type TareaConIntervalo,
} from '../scheduled-tasks-settings';

/**
 * Un ajuste técnico: define cómo corre un proceso (cada cuánto, cuánto toma por
 * vez), no qué hace con los datos de la empresa. Lo fija la plataforma, con un
 * valor general y, si hace falta, uno propio para una empresa.
 */
export interface AjusteTecnico {
  /** `proceso.campo`: identifica al ajuste en la base y en la API. */
  key: string;
  process:
    | ProcesoAutomatico
    | ConfigurableProcess.SCHEDULED_TASKS
    | typeof PROCESO_DEL_SONDEO;
  processTitle: string;
  field: string;
  label: string;
  unit: string;
  min: number;
  max: number;
  /** El valor es múltiplo de este paso (el ciclo de base de cada tarea). */
  step: number;
  default: number;
}

/**
 * Los campos de los procesos automáticos que son de la plataforma. El resto es
 * de la empresa: umbrales, plazos, horarios de corrida y el encendido.
 */
export const CAMPOS_DE_LA_PLATAFORMA: Partial<
  Record<ProcesoAutomatico, readonly string[]>
> = {
  [ConfigurableProcess.ROUTE_BATCHING]: ['evaluationFrequencyMinutes'],
  [ConfigurableProcess.ROUTE_PLANNING]: [
    'etaRecalcMinSeconds',
    'etaRecalcMinMeters',
  ],
  [ConfigurableProcess.DOCUMENT_READING]: [
    'frequencyMinutes',
    'batchSize',
    'maxAttempts',
  ],
};

export function esCampoDeLaPlataforma(
  proceso: ProcesoAutomatico,
  campo: string,
): boolean {
  return CAMPOS_DE_LA_PLATAFORMA[proceso]?.includes(campo) ?? false;
}

const ETIQUETAS_DE_TAREAS: Record<TareaConIntervalo, string> = {
  dispatchRetrySeconds:
    'Cada cuánto se reintenta el despacho (ofertas vencidas y pedidos sin oferta)',
  reservationActivationSeconds:
    'Cada cuánto se activan las reservas con la seña paga',
  unpaidReservationExpirySeconds: 'Cada cuánto se vencen las reservas sin seña',
  unpaidMercadoPagoExpirySeconds:
    'Cada cuánto se vencen los pedidos de Mercado Pago sin pagar',
};

export const claveDeAjuste = (proceso: string, campo: string): string =>
  `${proceso}.${campo}`;

const DE_LAS_TAREAS: AjusteTecnico[] = (
  Object.keys(TIC_SEGUNDOS) as TareaConIntervalo[]
).map((tarea) => ({
  key: claveDeAjuste(ConfigurableProcess.SCHEDULED_TASKS, tarea),
  process: ConfigurableProcess.SCHEDULED_TASKS,
  processTitle: 'Tareas programadas',
  field: tarea,
  label: ETIQUETAS_DE_TAREAS[tarea],
  unit: 's',
  min: TIC_SEGUNDOS[tarea],
  max: MAXIMO_SEGUNDOS[tarea],
  step: TIC_SEGUNDOS[tarea],
  default: FRECUENCIAS_POR_DEFECTO[tarea],
}));

const DE_LOS_PROCESOS: AjusteTecnico[] = (
  Object.entries(CAMPOS_DE_LA_PLATAFORMA) as Array<
    [ProcesoAutomatico, readonly string[]]
  >
).flatMap(([proceso, campos]) =>
  ESQUEMAS[proceso].fields
    .filter((c) => campos.includes(c.key))
    .map((c) => ({
      key: claveDeAjuste(proceso, c.key),
      process: proceso,
      processTitle: ESQUEMAS[proceso].title,
      field: c.key,
      label: c.description,
      unit: c.unit ?? '',
      min: c.min,
      max: c.max,
      step: 1,
      default: c.default,
    })),
);

/** El sondeo de las integraciones es un proceso de la plataforma: su ajuste no es de ninguna empresa. */
export const PROCESO_DEL_SONDEO = 'integration_probe';
export const CLAVE_DE_LA_FRECUENCIA_DEL_SONDEO = claveDeAjuste(
  PROCESO_DEL_SONDEO,
  'frequencyMinutes',
);
/** El sondeo dispara cada 5 minutos: la frecuencia es un múltiplo de ese tic. */
export const TIC_DEL_SONDEO_MIN = 5;

const DE_LA_PLATAFORMA: AjusteTecnico[] = [
  {
    key: CLAVE_DE_LA_FRECUENCIA_DEL_SONDEO,
    process: PROCESO_DEL_SONDEO,
    processTitle: 'Sondeo de las integraciones',
    field: 'frequencyMinutes',
    label: 'Cada cuánto se sondean los servicios externos',
    unit: 'min',
    min: TIC_DEL_SONDEO_MIN,
    max: 60,
    step: TIC_DEL_SONDEO_MIN,
    default: TIC_DEL_SONDEO_MIN,
  },
];

/** Todos los ajustes técnicos, en el orden en que se muestran. */
export const AJUSTES_TECNICOS: readonly AjusteTecnico[] = [
  ...DE_LAS_TAREAS,
  ...DE_LOS_PROCESOS,
  ...DE_LA_PLATAFORMA,
];

export const ajustesDe = (proceso: string): readonly AjusteTecnico[] =>
  AJUSTES_TECNICOS.filter((a) => String(a.process) === proceso);

export function valorDeAjusteValido(a: AjusteTecnico, valor: unknown): boolean {
  return (
    typeof valor === 'number' &&
    Number.isInteger(valor) &&
    valor >= a.min &&
    valor <= a.max &&
    valor % a.step === 0
  );
}

/** El mensaje para un valor que no respeta el rango o el paso del ajuste. */
export function mensajeDeAjusteInvalido(a: AjusteTecnico): string {
  const paso = a.step > 1 ? ` y múltiplo de ${a.step}` : '';
  return `Valor: tiene que ser un entero entre ${a.min} y ${a.max}${paso}`;
}

/** El respaldo en la base: clave conocida y valor dentro de su rango y paso. */
export const CHECK_VALOR_DEL_AJUSTE = `CASE "setting_key" ${AJUSTES_TECNICOS.map(
  (a) =>
    `WHEN '${a.key}' THEN "value" IS NULL OR ("value" BETWEEN ${a.min} AND ${a.max} AND "value" % ${a.step} = 0)`,
).join(' ')} ELSE false END`;
