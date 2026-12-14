import { ConfigService } from '@nestjs/config';

const enviar = jest.fn();
const listarDominios = jest.fn();
jest.mock('resend', () => ({
  Resend: jest.fn().mockImplementation(() => ({
    emails: { send: enviar },
    domains: { list: listarDominios },
  })),
}));

import { crearObservadaDePrueba } from '../../observability/integraciones/testing/observada-de-prueba';
import { TipoDeErrorDelCorreo } from '../outbox/domain/email-outbox';
import { ErrorDeTransporte } from '../ports/email-transport.port';
import { clasificarErrorDeTransporte } from './clasificar-error-de-resend';
import { ResendEmailTransport } from './resend-email.transport';

const CORREO = { to: 'a@b.com', subject: 'Asunto', html: '<p>h</p>' };
const CLAVE = { idempotencyKey: 'id-1:0' };

describe('clasificarErrorDeTransporte', () => {
  const tipo = (kind: TipoDeErrorDelCorreo, code: string | null = null) =>
    new ErrorDeTransporte(kind, 'x', null, code);

  it.each([
    TipoDeErrorDelCorreo.INVALID_RECIPIENT,
    TipoDeErrorDelCorreo.REJECTED,
    TipoDeErrorDelCorreo.RENDER,
  ])('%s es del correo, no de Resend', (kind) => {
    expect(clasificarErrorDeTransporte(tipo(kind))).toBe('business');
  });

  it('un envío que Resend ya había aceptado no es falla', () => {
    expect(
      clasificarErrorDeTransporte(
        tipo(TipoDeErrorDelCorreo.UNKNOWN, 'already_accepted'),
      ),
    ).toBe('business');
  });

  it('la configuración es la credencial rechazada y el plazo es timeout', () => {
    expect(clasificarErrorDeTransporte(tipo(TipoDeErrorDelCorreo.CONFIG))).toBe(
      'rejected',
    );
    expect(
      clasificarErrorDeTransporte(tipo(TipoDeErrorDelCorreo.TIMEOUT)),
    ).toBe('timeout');
  });

  it.each([
    TipoDeErrorDelCorreo.RATE_LIMITED,
    TipoDeErrorDelCorreo.PROVIDER_DOWN,
    TipoDeErrorDelCorreo.UNKNOWN,
  ])('%s es una falla del servicio', (kind) => {
    expect(clasificarErrorDeTransporte(tipo(kind))).toBe('error');
  });

  it('un error que no es del transporte se clasifica por omisión', () => {
    expect(clasificarErrorDeTransporte({ status: 401 })).toBe('rejected');
    expect(clasificarErrorDeTransporte(new Error('x'))).toBe('error');
  });
});

describe('ResendEmailTransport observado', () => {
  const armar = (valores: Record<string, string | undefined>) => {
    const t = crearObservadaDePrueba();
    const transporte = new ResendEmailTransport(
      { get: (k: string) => valores[k] } as unknown as ConfigService,
      t.obs,
    );
    return { t, transporte };
  };

  beforeEach(() => {
    enviar.mockReset().mockResolvedValue({ data: { id: 'm' }, error: null });
    listarDominios.mockReset().mockResolvedValue({ data: {}, error: null });
  });

  it('un envío correcto cuenta como llamada a resend', async () => {
    const { t, transporte } = armar({ RESEND_API_KEY: 'k' });
    await transporte.entregar(CORREO, CLAVE);
    expect(await t.llamadas()).toEqual([
      expect.objectContaining({
        integration: 'resend',
        operation: 'send',
        calls: 1,
        errors: 0,
      }),
    ]);
  });

  it('un destinatario inválido no es falla de Resend', async () => {
    enviar.mockResolvedValue({
      data: null,
      error: {
        name: 'validation_error',
        message: 'Invalid `to` field',
        statusCode: 422,
      },
    });
    const { t, transporte } = armar({ RESEND_API_KEY: 'k' });
    await expect(transporte.entregar(CORREO, CLAVE)).rejects.toBeInstanceOf(
      ErrorDeTransporte,
    );
    expect(await t.llamadas()).toEqual([
      expect.objectContaining({ calls: 1, errors: 0, rejected: 0 }),
    ]);
    expect(t.eventos()).toHaveLength(0);
  });

  it('una caída de Resend cuenta como error y una clave rechazada como credencial', async () => {
    enviar.mockResolvedValueOnce({
      data: null,
      error: { name: 'application_error', message: 'caído', statusCode: 500 },
    });
    const { t, transporte } = armar({ RESEND_API_KEY: 'k' });
    await expect(transporte.entregar(CORREO, CLAVE)).rejects.toBeDefined();
    enviar.mockResolvedValueOnce({
      data: null,
      error: { name: 'invalid_api_key', message: 'clave', statusCode: 401 },
    });
    await expect(transporte.entregar(CORREO, CLAVE)).rejects.toBeDefined();
    expect(await t.llamadas()).toEqual([
      expect.objectContaining({ calls: 2, errors: 1, rejected: 1 }),
    ]);
    expect(t.eventos().map((e) => e.kind)).toEqual([
      'call_failed',
      'credential_rejected',
    ]);
  });

  it('sin clave no se llama a nadie: no cuenta', async () => {
    const { t, transporte } = armar({});
    await expect(transporte.entregar(CORREO, CLAVE)).rejects.toMatchObject({
      code: 'not_configured',
    });
    expect(await t.llamadas()).toEqual([]);
    expect(transporte.estaConfigurado()).toBe(false);
  });

  it('probe lista los dominios sin mandar nada y lanza si Resend falla', async () => {
    const { t, transporte } = armar({ RESEND_API_KEY: 'k' });
    expect(transporte.estaConfigurado()).toBe(true);
    await transporte.probe();
    expect(listarDominios).toHaveBeenCalledTimes(1);
    expect(enviar).not.toHaveBeenCalled();
    listarDominios.mockResolvedValueOnce({
      data: null,
      error: { name: 'application_error', message: 'caído', statusCode: 500 },
    });
    await expect(transporte.probe()).rejects.toBeInstanceOf(ErrorDeTransporte);
    listarDominios.mockImplementationOnce(() => new Promise(() => undefined));
    await expect(transporte.probe(20)).rejects.toMatchObject({
      kind: TipoDeErrorDelCorreo.TIMEOUT,
    });
    // El sondeo no se cuenta solo.
    expect(await t.llamadas()).toEqual([]);
    await expect(armar({}).transporte.probe()).rejects.toThrow(
      'no está configurado',
    );
  });
});
