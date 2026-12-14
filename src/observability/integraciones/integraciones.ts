/**
 * Vocabulario cerrado de las integraciones observadas (DISENO-OBSERVABILIDAD
 * §5.4). Las claves de agregación no son texto libre: la base las respalda con
 * un CHECK y la cardinalidad queda acotada.
 */
export const INTEGRACIONES = [
  'mercadopago',
  'firebase_auth',
  'fcm',
  's3',
  'osrm',
  'resend',
  'document_reader',
  'redis',
  'postgres',
] as const;

export type Integracion = (typeof INTEGRACIONES)[number];

export function esIntegracion(valor: unknown): valor is Integracion {
  return (
    typeof valor === 'string' &&
    (INTEGRACIONES as readonly string[]).includes(valor)
  );
}

/** Operaciones de cada integración (vocabulario cerrado, también respaldado en la base). */
export const OPERACIONES: Readonly<Record<Integracion, readonly string[]>> = {
  mercadopago: [
    'payment_get',
    'payment_search',
    'preference_create',
    'preference_update',
    'refund_create',
    'chargeback_get',
    'report_request',
    'report_list',
    'report_download',
    'webhook_in',
  ],
  firebase_auth: [
    'verify_token',
    'user_create',
    'user_get',
    'user_update',
    'user_delete',
    'revoke_tokens',
    'link_generate',
  ],
  fcm: ['send'],
  s3: ['put', 'get', 'delete', 'sign', 'probe'],
  osrm: ['table', 'route', 'probe'],
  resend: ['send', 'probe'],
  document_reader: ['read', 'assistant_query'],
  redis: ['probe'],
  postgres: ['probe'],
};

export const TODAS_LAS_OPERACIONES: readonly string[] = [
  ...new Set(Object.values(OPERACIONES).flat()),
];

/** Etiqueta en castellano de cada integración, para el panel y los avisos. */
export const ETIQUETA_DE_INTEGRACION: Readonly<Record<Integracion, string>> = {
  mercadopago: 'Mercado Pago',
  firebase_auth: 'Firebase Authentication',
  fcm: 'Notificaciones push (FCM)',
  s3: 'Archivos (Amazon S3)',
  osrm: 'Cálculo de rutas (OSRM)',
  resend: 'Envío de correos (Resend)',
  document_reader: 'Lector de documentos (IA)',
  redis: 'Redis',
  postgres: 'Base de datos',
};

/** Las que tienen un sondeo liviano propio (D-O6). Mercado Pago, Firebase y el lector son sólo pasivos. */
export const SONDEABLES: readonly Integracion[] = [
  's3',
  'osrm',
  'resend',
  'redis',
  'postgres',
];

export function esSondeable(integracion: Integracion): boolean {
  return SONDEABLES.includes(integracion);
}

/** El resultado de una llamada, ya clasificado. */
export type ResultadoDeLlamada =
  | 'ok'
  | 'error'
  | 'timeout'
  | 'fallback'
  | 'rejected';

/** Lo que un adaptador dice de un error que lanzó la llamada. */
export type ClasificacionDeError =
  | 'error'
  | 'timeout'
  | 'rejected'
  /** Un rechazo de negocio (pago rechazado, correo inválido, objeto inexistente): la integración respondió bien. */
  | 'business';

export type TipoDeEvento =
  | 'webhook_received'
  | 'call_failed'
  | 'fallback'
  | 'credential_rejected'
  | 'probe_failed'
  | 'probe_recovered'
  | 'reprocessed';

export const TIPOS_DE_EVENTO: readonly TipoDeEvento[] = [
  'webhook_received',
  'call_failed',
  'fallback',
  'credential_rejected',
  'probe_failed',
  'probe_recovered',
  'reprocessed',
];

export const RESULTADOS_DE_EVENTO = [
  'ok',
  'invalid_signature',
  'duplicate',
  'ignored',
  'error',
  'timeout',
] as const;

export type ResultadoDeEvento = (typeof RESULTADOS_DE_EVENTO)[number];

/** La clave de las llamadas que no son de una empresa (la plataforma). */
export const SIN_EMPRESA = '00000000-0000-0000-0000-000000000000';

/** Tope de eventos de falla por integración, operación y minuto. */
export const TOPE_DE_EVENTOS_POR_MINUTO = 5;

/** Los topes del histograma de demora, en ms (`lat_le_100`, …, `lat_gt_3000`). */
export const TOPES_DE_DEMORA_MS = [100, 300, 1000, 3000] as const;

/** Umbral de p95 (ms) a partir del cual una integración se considera degradada. */
export const UMBRAL_P95_MS: Readonly<Record<Integracion, number>> = {
  mercadopago: 3000,
  firebase_auth: 3000,
  fcm: 3000,
  s3: 3000,
  osrm: 3000,
  resend: 3000,
  document_reader: 60_000,
  redis: 300,
  postgres: 1000,
};
