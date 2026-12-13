import { clasificarPorOmision } from '../observability/integraciones/clasificacion';
import type { ClasificacionDeError } from '../observability/integraciones/integraciones';

const OBJETO_INEXISTENTE = new Set(['NoSuchKey', 'NotFound']);

/**
 * Un objeto que no existe (`NoSuchKey`, 404) es una respuesta válida de S3, no
 * una falla de la integración. Un 403 (`AccessDenied`, `InvalidAccessKeyId`,
 * `SignatureDoesNotMatch`) es la credencial rechazada.
 */
export function clasificarErrorDeS3(error: unknown): ClasificacionDeError {
  const nombre = (error as { name?: unknown } | null)?.name;
  const estado = (error as { $metadata?: { httpStatusCode?: unknown } } | null)
    ?.$metadata?.httpStatusCode;
  if (
    (typeof nombre === 'string' && OBJETO_INEXISTENTE.has(nombre)) ||
    estado === 404
  ) {
    return 'business';
  }
  return clasificarPorOmision(error);
}
