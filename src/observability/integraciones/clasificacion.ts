import type { ClasificacionDeError } from './integraciones';

const CODIGOS_DE_PLAZO = new Set([
  'ETIMEDOUT',
  'ECONNABORTED',
  'ESOCKETTIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

const NOMBRES_DE_PLAZO = new Set([
  'TimeoutError',
  'AbortError',
  'RequestTimeoutError',
  'TimeoutOverrideError',
]);

function leer(origen: unknown, clave: string): unknown {
  return typeof origen === 'object' && origen !== null
    ? (origen as Record<string, unknown>)[clave]
    : undefined;
}

/** El estado HTTP que trae un error, de donde lo ponga cada SDK (fetch propio, axios, AWS, Resend, MP). */
export function estadoHttpDe(error: unknown): number | null {
  const candidatos = [
    leer(error, 'status'),
    leer(error, 'statusCode'),
    leer(leer(error, 'response'), 'status'),
    leer(leer(error, '$metadata'), 'httpStatusCode'),
    leer(leer(error, 'cause'), 'status'),
  ];
  for (const c of candidatos) {
    if (typeof c === 'number' && Number.isInteger(c) && c >= 100 && c < 600) {
      return c;
    }
  }
  return null;
}

/** ¿El error es un plazo vencido (AbortSignal.timeout, socket, `ETIMEDOUT`)? */
export function esPlazoVencido(error: unknown): boolean {
  // El SDK de Anthropic deja `name` en «Error»: el tipo está en la clase.
  const nombre = [leer(error, 'name'), leer(leer(error, 'constructor'), 'name')]
    .filter((n): n is string => typeof n === 'string')
    .find((n) => NOMBRES_DE_PLAZO.has(n) || /timeout/i.test(n));
  const mensaje = leer(error, 'message');
  const codigo = leer(error, 'code');
  const causa = leer(error, 'cause');
  return (
    nombre !== undefined ||
    // «Request timed out.» (SDK de Anthropic), «timeout of 5000ms exceeded» (axios).
    (typeof mensaje === 'string' && /time(d)?[ -]?out/i.test(mensaje)) ||
    (typeof codigo === 'string' && CODIGOS_DE_PLAZO.has(codigo)) ||
    (causa !== undefined && causa !== error && esPlazoVencido(causa))
  );
}

/**
 * La clasificación de un error cuando el adaptador no dice nada: un plazo
 * vencido es `timeout`, un 401 o 403 es una credencial rechazada y el resto una
 * falla. Un rechazo de negocio (un 4xx que es respuesta válida del proveedor)
 * lo distingue cada adaptador.
 */
export function clasificarPorOmision(error: unknown): ClasificacionDeError {
  if (esPlazoVencido(error)) return 'timeout';
  const estado = estadoHttpDe(error);
  if (estado === 401 || estado === 403) return 'rejected';
  return 'error';
}

/** El texto de un error cualquiera (sin sanear: el saneado lo hace quien guarda). */
export function textoDeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message ? `${error.name}: ${error.message}` : error.name;
  }
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}
