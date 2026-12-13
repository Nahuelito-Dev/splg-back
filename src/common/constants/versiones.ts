import { VERSION_NEUTRAL } from '@nestjs/common';

/**
 * Una ruta de la v1 publicada también en la v3 con el mismo contrato. Conserva
 * `/api/...` y `/api/v1/...` (el `defaultVersion` de `main.ts`) y suma
 * `/api/v3/...`.
 */
export const V1_Y_V3: Array<string | typeof VERSION_NEUTRAL> = [
  VERSION_NEUTRAL,
  '1',
  '3',
];

/**
 * Para un método de un controller publicado en la v3 que se queda en la v1:
 * en la v3 (o la v2) ese método y path tienen otro contrato.
 */
export const SOLO_V1: Array<string | typeof VERSION_NEUTRAL> = [
  VERSION_NEUTRAL,
  '1',
];
