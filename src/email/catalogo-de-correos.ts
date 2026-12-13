/**
 * Los tipos de correo que el sistema manda: cómo se llaman en el panel, qué
 * urgencia tienen y cuánto tiempo sirve mandarlos. Un correo que no se pudo
 * entregar antes de su vigencia se descarta (`expired`): un aviso de ayer ya no
 * le sirve a nadie. Un tipo que no figura usa `CORREO_SIN_CATALOGAR`.
 */
const MINUTO_MS = 60_000;
const HORA_MS = 60 * MINUTO_MS;

/** 0 cuenta (reseteo, verificación), 1 operativo, 2 resumen. */
export type PrioridadDeCorreo = 0 | 1 | 2;

export interface DefinicionDeCorreo {
  /** En castellano, para el filtro y la lista del panel. */
  etiqueta: string;
  prioridad: PrioridadDeCorreo;
  /** Cuánto sirve mandarlo desde que se encola. */
  vigenciaMs: number;
  /** Si el panel puede reenviarlo a mano. */
  reenviable: boolean;
}

export const CATALOGO_DE_CORREOS: Readonly<Record<string, DefinicionDeCorreo>> =
  {
    PASSWORD_RESET: {
      etiqueta: 'Recuperación de contraseña',
      prioridad: 0,
      vigenciaMs: 30 * MINUTO_MS,
      reenviable: true,
    },
    EMAIL_VERIFICATION: {
      etiqueta: 'Verificación de correo',
      prioridad: 0,
      vigenciaMs: 24 * HORA_MS,
      reenviable: true,
    },
    COMPANY_ONBOARDING: {
      etiqueta: 'Alta de la empresa',
      prioridad: 0,
      vigenciaMs: 24 * HORA_MS,
      reenviable: true,
    },
    COMPANY_ADMIN_ACCESS: {
      etiqueta: 'Acceso de un administrador de la empresa',
      prioridad: 0,
      vigenciaMs: 24 * HORA_MS,
      reenviable: false,
    },
    WELCOME: {
      etiqueta: 'Bienvenida',
      prioridad: 1,
      vigenciaMs: 24 * HORA_MS,
      reenviable: true,
    },
    EMAIL_CHANGE_NOTIFICATION: {
      etiqueta: 'Aviso de cambio de correo',
      prioridad: 1,
      vigenciaMs: 24 * HORA_MS,
      reenviable: true,
    },
    ADMIN_NOTIFICATION: {
      etiqueta: 'Aviso al administrador',
      prioridad: 1,
      vigenciaMs: 48 * HORA_MS,
      reenviable: true,
    },
    SUPPORT_NOTICE: {
      etiqueta: 'Aviso al soporte de la plataforma',
      prioridad: 1,
      vigenciaMs: 24 * HORA_MS,
      reenviable: true,
    },
    REVISIT_NOTICE: {
      etiqueta: 'Aviso de nueva visita',
      prioridad: 1,
      vigenciaMs: 24 * HORA_MS,
      reenviable: true,
    },
    ATTENDANCE_OPEN: {
      etiqueta: 'Jornada abierta sin cerrar',
      prioridad: 1,
      vigenciaMs: 24 * HORA_MS,
      reenviable: true,
    },
    DRIVER_SETTLEMENT_PENDING: {
      etiqueta: 'Rendiciones de choferes pendientes',
      prioridad: 2,
      vigenciaMs: 12 * HORA_MS,
      reenviable: true,
    },
    FLEET_ALERT: {
      etiqueta: 'Vencimientos de la flota',
      prioridad: 2,
      vigenciaMs: 12 * HORA_MS,
      reenviable: true,
    },
    MAINTENANCE_PROPOSAL: {
      etiqueta: 'Propuesta de mantenimiento',
      prioridad: 1,
      vigenciaMs: 48 * HORA_MS,
      reenviable: true,
    },
    MAINTENANCE_CONFIRMED: {
      etiqueta: 'Mantenimiento confirmado',
      prioridad: 1,
      vigenciaMs: 48 * HORA_MS,
      reenviable: true,
    },
    STOCK_ALERT: {
      etiqueta: 'Alerta de stock',
      prioridad: 2,
      vigenciaMs: 12 * HORA_MS,
      reenviable: true,
    },
    FLEET_EXPENSE: {
      etiqueta: 'Gasto de la flota',
      prioridad: 1,
      vigenciaMs: 24 * HORA_MS,
      reenviable: true,
    },
  };

export const CORREO_SIN_CATALOGAR: DefinicionDeCorreo = {
  etiqueta: 'Otro correo',
  prioridad: 1,
  vigenciaMs: 24 * HORA_MS,
  reenviable: true,
};

export function definicionDeCorreo(tipo: string): DefinicionDeCorreo {
  return Object.hasOwn(CATALOGO_DE_CORREOS, tipo)
    ? CATALOGO_DE_CORREOS[tipo]
    : CORREO_SIN_CATALOGAR;
}

/** Cómo se llama el tipo en el panel; el tipo crudo si no está catalogado. */
export function etiquetaDeCorreo(tipo: string): string {
  return Object.hasOwn(CATALOGO_DE_CORREOS, tipo)
    ? CATALOGO_DE_CORREOS[tipo].etiqueta
    : tipo;
}
