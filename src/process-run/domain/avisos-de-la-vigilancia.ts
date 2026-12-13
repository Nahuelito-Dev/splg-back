import { createHash } from 'node:crypto';
import type { CorteDelServidor } from './process-health';

/** Desde cuántos avisos nuevos en una misma pasada sale uno solo que los resume. */
export const AVISOS_PARA_RESUMIR = 4;

/** Cuántos nombres lleva el resumen antes del «y N más». */
export const NOMBRES_EN_EL_RESUMEN = 8;

const DESFASAJE_ARGENTINA_MS = 3 * 3600_000;

/** `dd/mm/aaaa HH:MM` en hora argentina (sin horario de verano: -3 todo el año). */
export function horaArgentina(instante: Date): string {
  const local = new Date(instante.getTime() - DESFASAJE_ARGENTINA_MS);
  const [anio, mes, dia, hora, minuto] = [
    local.getUTCFullYear(),
    local.getUTCMonth() + 1,
    local.getUTCDate(),
    local.getUTCHours(),
    local.getUTCMinutes(),
  ].map((n) => String(n).padStart(2, '0'));
  return `${dia}/${mes}/${anio} ${hora}:${minuto}`;
}

function plural(n: number, singular: string, plural: string): string {
  return `${n} ${n === 1 ? singular : plural}`;
}

/** «10 horas y 5 minutos», «45 minutos», «1 día y 2 horas»: las dos unidades más grandes que no son cero. */
export function duracionEnPalabras(ms: number): string {
  const minutosTotales = Math.max(0, Math.round(ms / 60_000));
  const dias = Math.floor(minutosTotales / 1440);
  const horas = Math.floor((minutosTotales % 1440) / 60);
  const minutos = minutosTotales % 60;
  const partes = [
    dias > 0 ? plural(dias, 'día', 'días') : null,
    horas > 0 ? plural(horas, 'hora', 'horas') : null,
    minutos > 0 ? plural(minutos, 'minuto', 'minutos') : null,
  ].filter((p): p is string => p !== null);
  if (partes.length === 0) return '0 minutos';
  return partes.slice(0, 2).join(' y ');
}

export interface AvisoDeCorte {
  title: string;
  body: string;
  dedupeKey: string;
}

/** El aviso de un corte del servidor: único por corte (la clave es el instante en que empezó). */
export function avisoDelCorte(corte: CorteDelServidor): AvisoDeCorte {
  const duracion = duracionEnPalabras(
    corte.hasta.getTime() - corte.desde.getTime(),
  );
  return {
    title: 'El sistema estuvo sin correr procesos',
    body: `Entre el ${horaArgentina(corte.desde)} y el ${horaArgentina(corte.hasta)} (hora argentina) no corrió ningún proceso automático: ${duracion}. Ese tiempo no cuenta como atraso.`,
    dedupeKey: `server-gap:${corte.desde.toISOString()}`,
  };
}

/** Un aviso de proceso que esta pasada quiere emitir. */
export interface AlertaDeProceso {
  dedupeKey: string;
  /** Cómo se lo nombra en el resumen: «Título» o «Título de Empresa». */
  nombre: string;
  /** El proceso, para enlazar al monitoreo. */
  proceso: string;
}

/** El aviso único que reemplaza a 4 o más de una misma pasada. */
export function resumenDeAlertas(
  alertas: readonly AlertaDeProceso[],
  dia: string,
): {
  title: string;
  body: string;
  dedupeKey: string;
  link: { entity: string; id: string };
} {
  const nombres = [...new Set(alertas.map((a) => a.nombre))];
  const visibles = nombres.slice(0, NOMBRES_EN_EL_RESUMEN);
  const resto = nombres.length - visibles.length;
  const lista = visibles.join('; ') + (resto > 0 ? `; y ${resto} más` : '');
  const huella = createHash('sha1')
    .update(
      alertas
        .map((a) => a.dedupeKey)
        .sort()
        .join('|'),
    )
    .digest('hex')
    .slice(0, 16);
  return {
    title: `Procesos automáticos: ${plural(alertas.length, 'aviso', 'avisos')}`,
    body: `${plural(alertas.length, 'proceso necesita', 'procesos necesitan')} atención: ${lista}.`,
    dedupeKey: `process-run-resumen:${dia}:${huella}`,
    link: { entity: 'process-run', id: alertas[0].proceso },
  };
}
