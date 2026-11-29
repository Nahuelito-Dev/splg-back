import { SetMetadata } from '@nestjs/common';

export const AUDITA_INGRESO_FALLIDO_KEY = 'auditaIngresoFallido';

/**
 * Un 401 de esta ruta que llega con un token verificado queda asentado como
 * «Ingreso fallido» en la auditoría de sesión (`IngresosFallidosService`). Se
 * marca sólo el método de ingreso (`POST /v3/auth/session`): en cualquier otra
 * ruta un 401 es un token vencido o una cuenta mal configurada, no un ingreso.
 */
export const AuditaIngresoFallido = () =>
  SetMetadata(AUDITA_INGRESO_FALLIDO_KEY, true);
