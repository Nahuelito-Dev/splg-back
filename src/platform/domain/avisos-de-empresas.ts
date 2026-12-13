import {
  diaArgentino,
  diasEntre,
  lunesDeLaSemana,
} from '../../common/utils/dias-argentina';
import { horaArgentina } from '../../process-run/domain/avisos-de-la-vigilancia';

/** Con cuántos días de anticipación se avisa que vence una prueba, del más lejano al más cercano. */
export const UMBRALES_DE_LA_PRUEBA = [7, 3, 1] as const;

export type UmbralDeLaPrueba = (typeof UMBRALES_DE_LA_PRUEBA)[number];

/**
 * Cuántos días después de vencida una prueba todavía se avisa que venció (si el
 * proceso no corrió justo ese día). Pasado eso, la prueba vencida es historia
 * vieja y no vale un aviso nuevo.
 */
export const DIAS_PARA_AVISAR_UN_VENCIMIENTO = 7;

/** Cuántas horas tiene que tener una empresa para que su falta de administrador sea un aviso. */
export const HORAS_DE_GRACIA_DE_UNA_EMPRESA_NUEVA = 24;

/** Los días que faltan para el fin de la prueba, en calendario argentino (0 = vence hoy, negativo = ya pasó el día). */
export function diasParaElFin(ahora: Date, finDeLaPrueba: Date): number {
  return diasEntre(diaArgentino(ahora), diaArgentino(finDeLaPrueba));
}

/**
 * El umbral que corresponde avisar hoy: el más urgente que ya se alcanzó (con
 * 5 días faltantes es el de 7; si el proceso no corrió y faltan 2, es el de 3,
 * no el de 7 ni los dos). Fuera de los 7 días o con el día de fin ya llegado,
 * ninguno.
 */
export function umbralDeAviso(diasFaltantes: number): UmbralDeLaPrueba | null {
  if (diasFaltantes < 1) return null;
  const alcanzados = UMBRALES_DE_LA_PRUEBA.filter((u) => diasFaltantes <= u);
  return alcanzados.length === 0 ? null : alcanzados[alcanzados.length - 1];
}

/** Si la prueba venció (el fin ya pasó) y todavía vale avisarlo. */
export function vencioYSeAviso(ahora: Date, finDeLaPrueba: Date): boolean {
  if (finDeLaPrueba.getTime() > ahora.getTime()) return false;
  return (
    diasParaElFin(ahora, finDeLaPrueba) >= -DIAS_PARA_AVISAR_UN_VENCIMIENTO
  );
}

export interface AvisoDeEmpresa {
  kind: string;
  title: string;
  body: string;
  dedupeKey: string;
}

/** `dd/mm/aaaa` en hora argentina del instante. */
function fechaArgentina(instante: Date): string {
  return horaArgentina(instante).slice(0, 10);
}

/** El aviso de que la prueba vence en 7, 3 o 1 día. Se repite sólo si cambia la fecha de fin o el umbral. */
export function avisoDeLaPruebaPorVencer(
  empresa: { id: string; nombre: string },
  finDeLaPrueba: Date,
  umbral: UmbralDeLaPrueba,
): AvisoDeEmpresa {
  const cuando = umbral === 1 ? 'mañana' : `en ${umbral} días`;
  return {
    kind: 'company_trial_ending',
    title: `La prueba de ${empresa.nombre} vence ${cuando}`,
    body: `La prueba de ${empresa.nombre} termina el ${fechaArgentina(finDeLaPrueba)}. Si sigue como cliente, hay que pasarla a activa antes de esa fecha.`,
    dedupeKey: `company-trial-ending:${empresa.id}:${diaArgentino(finDeLaPrueba)}:${umbral}`,
  };
}

/** El aviso de que la prueba venció. */
export function avisoDeLaPruebaVencida(
  empresa: { id: string; nombre: string },
  finDeLaPrueba: Date,
): AvisoDeEmpresa {
  return {
    kind: 'company_trial_ended',
    title: `Venció la prueba de ${empresa.nombre}`,
    body: `La prueba de ${empresa.nombre} terminó el ${fechaArgentina(finDeLaPrueba)} y la empresa sigue en prueba.`,
    dedupeKey: `company-trial-ended:${empresa.id}:${diaArgentino(finDeLaPrueba)}`,
  };
}

/** Un aviso por semana (la clave lleva el lunes argentino) mientras la empresa siga sin quien pueda entrar. */
export function avisoDeEmpresaSinAdministrador(
  empresa: { id: string; nombre: string },
  ahora: Date,
): AvisoDeEmpresa {
  return {
    kind: 'company_without_admin',
    title: `${empresa.nombre} se quedó sin administrador`,
    body: `${empresa.nombre} no tiene ningún administrador que pueda entrar (todos están bloqueados o dados de baja). Hay que dar de alta uno o desbloquear una cuenta desde la ficha de la empresa.`,
    dedupeKey: `company-without-admin:${empresa.id}:${lunesDeLaSemana(diaArgentino(ahora))}`,
  };
}
