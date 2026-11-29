import { SetMetadata } from '@nestjs/common';

export const SIN_CONTROL_DE_SESION_KEY = 'sinControlDeSesion';

/**
 * La ruta no mira `X-Session-Id` (ni lo exige ni lo valida): la salida
 * (`POST /v3/auth/logout`) tiene que poder llamarse con una sesión que ya
 * reemplazaron o cerraron, para que el cliente limpie lo suyo. Las rutas
 * `@Public()` y `@SoloIdentidadFirebase()` tampoco lo miran, sin esta marca.
 */
export const SinControlDeSesion = () =>
  SetMetadata(SIN_CONTROL_DE_SESION_KEY, true);
