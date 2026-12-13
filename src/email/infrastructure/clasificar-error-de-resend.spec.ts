import { TipoDeErrorDelCorreo as K } from '../outbox/domain/email-outbox';
import { clasificarErrorDeResend } from './clasificar-error-de-resend';

/** Las respuestas reales de Resend: `name`, `statusCode` y `message`. */
describe('clasificarErrorDeResend', () => {
  it.each([
    [
      '429 del tope por segundo (el que aparece en notification_log)',
      {
        name: 'rate_limit_exceeded',
        statusCode: 429,
        message:
          'Too many requests. You can only make 10 requests per second. See rate limit response headers for more information.',
      },
      K.RATE_LIMITED,
    ],
    ['429 sin nombre', { statusCode: 429, message: 'x' }, K.RATE_LIMITED],
    [
      'clave inválida',
      {
        name: 'invalid_api_key',
        statusCode: 403,
        message: 'API key is invalid',
      },
      K.CONFIG,
    ],
    [
      'sin clave',
      { name: 'missing_api_key', statusCode: 401, message: 'Missing API key' },
      K.CONFIG,
    ],
    [
      'remitente inválido',
      {
        name: 'invalid_from_address',
        statusCode: 403,
        message: 'Invalid from',
      },
      K.CONFIG,
    ],
    [
      'dominio sin verificar (sólo entrega a la cuenta)',
      {
        name: 'validation_error',
        statusCode: 403,
        message:
          'You can only send testing emails to your own email address (a@b.com). To send emails to other recipients, please verify a domain.',
      },
      K.CONFIG,
    ],
    [
      'destinatario inválido',
      {
        name: 'invalid_parameter',
        statusCode: 422,
        message:
          'Invalid `to` field. The email address needs to follow the `email@example.com` or `Name <email@example.com>` format.',
      },
      K.INVALID_RECIPIENT,
    ],
    [
      'otro 422 que no habla del destino',
      {
        name: 'missing_required_field',
        statusCode: 422,
        message: 'Missing `subject` field.',
      },
      K.REJECTED,
    ],
    [
      'error del servidor',
      { name: 'internal_server_error', statusCode: 500, message: 'x' },
      K.PROVIDER_DOWN,
    ],
    [
      'el SDK no pudo hablar con Resend',
      {
        name: 'application_error',
        message: 'Unable to fetch data. The request could not be resolved.',
      },
      K.PROVIDER_DOWN,
    ],
    [
      'misma clave en curso',
      { name: 'concurrent_idempotent_requests', statusCode: 409, message: 'x' },
      K.PROVIDER_DOWN,
    ],
    [
      'misma clave con otro contenido: el envío anterior ya se aceptó',
      { name: 'invalid_idempotent_request', statusCode: 409, message: 'x' },
      K.UNKNOWN,
    ],
    [
      'clave de idempotencia inválida',
      { name: 'invalid_idempotency_key', statusCode: 400, message: 'x' },
      K.REJECTED,
    ],
    [
      'lo que no se reconoce se reintenta',
      { name: 'raro', message: 'x' },
      K.UNKNOWN,
    ],
  ])('%s', (_caso, error, esperado) => {
    expect(clasificarErrorDeResend(error).kind).toBe(esperado);
  });

  it('la misma clave con otro contenido se marca como ya aceptada', () => {
    expect(
      clasificarErrorDeResend({
        name: 'invalid_idempotent_request',
        statusCode: 409,
        message: 'x',
      }).code,
    ).toBe('already_accepted');
  });

  it('conserva el mensaje y el status', () => {
    const e = clasificarErrorDeResend({
      name: 'rate_limit_exceeded',
      statusCode: 429,
      message: 'Too many',
    });
    expect(e.message).toBe('Too many');
    expect(e.httpStatus).toBe(429);
  });
});
