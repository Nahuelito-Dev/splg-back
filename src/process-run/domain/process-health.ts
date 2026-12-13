import {
  periodoEsperadoSeg,
  ProcessHealth,
  ProcessName,
  ProcessRunStatus,
} from './process-catalog';

/** Una corrida se considera atrasada si no arrancó en 1,5 veces su período. */
export const FACTOR_DE_ATRASO = 1.5;

export interface UltimaCorrida {
  status: ProcessRunStatus;
  startedAt: Date;
}

/**
 * El estado que se muestra de un proceso, según su última corrida:
 *  - `stuck`: sigue `running` hace más de `cuelgaMinutos`.
 *  - `running`: corre y todavía está a tiempo.
 *  - `failed`: la última terminó con error (aunque además esté atrasada).
 *  - `late`: el servidor lleva más de 1,5 períodos prendido desde la última corrida, sin
 *    contar los cortes (el borde exacto no es atraso).
 *  - `partial` / `ok`: resultado de la última.
 *  - `never`: no hay ninguna.
 */
export function evaluarSalud(
  ultima: UltimaCorrida | null,
  proceso: ProcessName,
  ahora: Date,
  cuelgaMinutos: number,
  cortes: readonly CorteDelServidor[] = [],
): ProcessHealth {
  if (!ultima) return ProcessHealth.NEVER;
  const transcurridoSeg =
    tiempoPrendidoMs(ultima.startedAt, ahora, cortes) / 1000;
  if (ultima.status === ProcessRunStatus.RUNNING) {
    const corriendoSeg = (ahora.getTime() - ultima.startedAt.getTime()) / 1000;
    return corriendoSeg > cuelgaMinutos * 60
      ? ProcessHealth.STUCK
      : ProcessHealth.RUNNING;
  }
  if (ultima.status === ProcessRunStatus.FAILED) return ProcessHealth.FAILED;
  if (transcurridoSeg > FACTOR_DE_ATRASO * periodoEsperadoSeg(proceso)) {
    return ProcessHealth.LATE;
  }
  return ultima.status === ProcessRunStatus.PARTIAL
    ? ProcessHealth.PARTIAL
    : ProcessHealth.OK;
}

/** Un hueco mayor a esto entre dos corridas seguidas de la vigilancia es un corte del servidor. */
export const CORTE_MINIMO_MS = 15 * 60_000;

/** Un período en que el servidor no corrió procesos: desde la última corrida de la vigilancia hasta la primera que volvió. */
export interface CorteDelServidor {
  desde: Date;
  hasta: Date;
}

/**
 * Los cortes del servidor según cuándo arrancó cada corrida de la vigilancia
 * (en cualquier orden): los huecos mayores a `CORTE_MINIMO_MS` (el borde
 * exacto no es corte), del más viejo al más nuevo.
 */
export function cortesDelServidor(
  inicios: readonly Date[],
  minimoMs: number = CORTE_MINIMO_MS,
): CorteDelServidor[] {
  const ordenados = [...inicios].sort((a, b) => a.getTime() - b.getTime());
  const cortes: CorteDelServidor[] = [];
  for (let i = 1; i < ordenados.length; i += 1) {
    if (ordenados[i].getTime() - ordenados[i - 1].getTime() > minimoMs) {
      cortes.push({ desde: ordenados[i - 1], hasta: ordenados[i] });
    }
  }
  return cortes;
}

/**
 * Cuánto estuvo prendido el servidor entre dos instantes: el tiempo transcurrido
 * menos lo que se superpone con cada corte. Se acumula de un corte al otro, así un
 * proceso diario se ve atrasado aunque la máquina se apague todas las noches.
 */
export function tiempoPrendidoMs(
  desde: Date,
  hasta: Date,
  cortes: readonly CorteDelServidor[],
): number {
  const apagado = cortes.reduce((total, corte) => {
    const inicio = Math.max(corte.desde.getTime(), desde.getTime());
    const fin = Math.min(corte.hasta.getTime(), hasta.getTime());
    return total + Math.max(0, fin - inicio);
  }, 0);
  return hasta.getTime() - desde.getTime() - apagado;
}

/**
 * Una falla seguida de una corrida `idle` (anduvo y no había trabajo) quedó
 * resuelta: vale como una corrida buena de esa hora. Una `idle` más vieja que la
 * falla, o ninguna, la deja como está.
 */
export function vigenteConSinTrabajo(
  ultima: UltimaCorrida,
  sinTrabajo: Date | null,
): UltimaCorrida {
  if (
    ultima.status === ProcessRunStatus.FAILED &&
    sinTrabajo &&
    sinTrabajo > ultima.startedAt
  ) {
    return { status: ProcessRunStatus.OK, startedAt: sinTrabajo };
  }
  return ultima;
}

/** Cuándo se espera la próxima corrida. */
export function proximaEsperada(startedAt: Date, proceso: ProcessName): Date {
  return new Date(startedAt.getTime() + periodoEsperadoSeg(proceso) * 1000);
}

/** Los estados que disparan un aviso al administrador. */
export const SALUD_CON_ALERTA: ReadonlySet<ProcessHealth> = new Set([
  ProcessHealth.LATE,
  ProcessHealth.FAILED,
  ProcessHealth.STUCK,
]);
