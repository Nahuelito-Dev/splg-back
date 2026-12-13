import { ConfigService } from '@nestjs/config';

const enviar = jest.fn();
jest.mock('resend', () => ({
  Resend: jest.fn().mockImplementation(() => ({ emails: { send: enviar } })),
}));

import { TipoDeErrorDelCorreo } from '../outbox/domain/email-outbox';
import { ErrorDeTransporte } from '../ports/email-transport.port';
import {
  PLAZO_DE_ENVIO_MS,
  REMITENTE_POR_OMISION,
  ResendEmailTransport,
} from './resend-email.transport';

const CORREO = { to: 'a@b.com', subject: 'Asunto', html: '<p>h</p>' };
const CLAVE = { idempotencyKey: 'id-1:0' };

function transporte(valores: Record<string, string | undefined>) {
  const config = {
    get: (clave: string) => valores[clave],
  } as unknown as ConfigService;
  return new ResendEmailTransport(config);
}

async function falla(promesa: Promise<unknown>): Promise<ErrorDeTransporte> {
  try {
    await promesa;
  } catch (error) {
    return error as ErrorDeTransporte;
  }
  throw new Error('Tenía que fallar');
}

describe('ResendEmailTransport', () => {
  beforeEach(() => {
    enviar
      .mockReset()
      .mockResolvedValue({ data: { id: 'msg-1' }, error: null });
  });

  it('entrega con la clave de idempotencia como segundo argumento del SDK y devuelve el id', async () => {
    const r = await transporte({ RESEND_API_KEY: 'k' }).entregar(CORREO, CLAVE);
    expect(r).toEqual({ providerId: 'msg-1' });
    expect(enviar).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'a@b.com', subject: 'Asunto' }),
      { idempotencyKey: 'id-1:0' },
    );
  });

  it('usa EMAIL_FROM como remitente', async () => {
    await transporte({
      RESEND_API_KEY: 'k',
      EMAIL_FROM: 'OrixTech <noreply@ejemplo.com>',
    }).entregar(CORREO, CLAVE);
    expect(enviar).toHaveBeenCalledWith(
      expect.objectContaining({ from: 'OrixTech <noreply@ejemplo.com>' }),
      expect.anything(),
    );
  });

  it('sin EMAIL_FROM usa el remitente de prueba de Resend', async () => {
    await transporte({ RESEND_API_KEY: 'k', EMAIL_FROM: '  ' }).entregar(
      CORREO,
      CLAVE,
    );
    expect(enviar).toHaveBeenCalledWith(
      expect.objectContaining({ from: REMITENTE_POR_OMISION }),
      expect.anything(),
    );
  });

  it('manda el texto plano cuando viene', async () => {
    await transporte({ RESEND_API_KEY: 'k' }).entregar(
      { ...CORREO, text: 't' },
      CLAVE,
    );
    expect(enviar).toHaveBeenCalledWith(
      expect.objectContaining({ html: '<p>h</p>', text: 't' }),
      expect.anything(),
    );
  });

  it('sin RESEND_API_KEY no envía y falla como config/not_configured', async () => {
    const e = await falla(transporte({}).entregar(CORREO, CLAVE));
    expect(e).toBeInstanceOf(ErrorDeTransporte);
    expect(e.kind).toBe(TipoDeErrorDelCorreo.CONFIG);
    expect(e.code).toBe('not_configured');
    expect(enviar).not.toHaveBeenCalled();
  });

  it('con EMAIL_REDIRECT_TO manda todo a esa dirección, marcado con el destinatario original', async () => {
    await transporte({
      RESEND_API_KEY: 'k',
      NODE_ENV: 'development',
      EMAIL_REDIRECT_TO: 'nahue@test.com',
    }).entregar(
      {
        to: 'cliente@b.com',
        subject: 'Hola',
        html: '<body><p>x</p></body>',
        text: 'x',
      },
      CLAVE,
    );
    const [[enviado]] = enviar.mock.calls as [
      [{ to: string; subject: string; html: string; text: string }],
    ];
    expect(enviado.to).toBe('nahue@test.com');
    expect(enviado.subject).toBe('[para: cliente@b.com] Hola');
    expect(enviado.html).toContain('Correo de prueba: era para');
    expect(enviado.text).toContain('era para cliente@b.com');
  });

  it('en producción ignora EMAIL_REDIRECT_TO', async () => {
    await transporte({
      RESEND_API_KEY: 'k',
      NODE_ENV: 'production',
      EMAIL_REDIRECT_TO: 'nahue@test.com',
    }).entregar({ to: 'cliente@b.com', subject: 'Hola', html: 'h' }, CLAVE);
    expect(enviar).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'cliente@b.com', subject: 'Hola' }),
      expect.anything(),
    );
  });

  describe('errores', () => {
    it('un error de Resend se clasifica con su nombre y su status', async () => {
      enviar.mockResolvedValueOnce({
        data: null,
        error: {
          name: 'rate_limit_exceeded',
          statusCode: 429,
          message: 'Too many requests',
        },
      });
      const e = await falla(
        transporte({ RESEND_API_KEY: 'k' }).entregar(CORREO, CLAVE),
      );
      expect(e.kind).toBe(TipoDeErrorDelCorreo.RATE_LIMITED);
      expect(e.httpStatus).toBe(429);
    });

    it('si el SDK lanza (la red) es provider_down', async () => {
      enviar.mockRejectedValueOnce(new Error('socket hang up'));
      const e = await falla(
        transporte({ RESEND_API_KEY: 'k' }).entregar(CORREO, CLAVE),
      );
      expect(e.kind).toBe(TipoDeErrorDelCorreo.PROVIDER_DOWN);
    });

    it('pasado el plazo, timeout', async () => {
      jest.useFakeTimers();
      try {
        enviar.mockReturnValueOnce(new Promise(() => undefined));
        const pendiente = falla(
          transporte({ RESEND_API_KEY: 'k' }).entregar(CORREO, CLAVE),
        );
        await jest.advanceTimersByTimeAsync(PLAZO_DE_ENVIO_MS + 1);
        const e = await pendiente;
        expect(e.kind).toBe(TipoDeErrorDelCorreo.TIMEOUT);
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
