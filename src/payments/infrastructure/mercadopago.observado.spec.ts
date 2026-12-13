import { ConfigService } from '@nestjs/config';
import { MercadoPagoCredentialsService } from '../../distributor/mercadopago-credentials.service';
import { crearObservadaDePrueba } from '../../observability/integraciones/testing/observada-de-prueba';
import { SIN_EMPRESA } from '../../observability/integraciones/integraciones';
import { clasificarErrorDeMercadoPago } from './clasificar-error-de-mercadopago';
import { MercadoPagoAdapter } from './mercadopago.adapter';

const obtenerPago = jest.fn();
const crearReintegro = jest.fn();
const crearPreferencia = jest.fn();

jest.mock('mercadopago', () => ({
  MercadoPagoConfig: jest.fn(),
  Preference: jest.fn().mockImplementation(() => ({
    create: (...a: unknown[]): unknown => crearPreferencia(...a),
    update: jest.fn(),
  })),
  WebhookSignatureValidator: { validate: jest.fn() },
  Payment: jest.fn().mockImplementation(() => ({
    get: (...a: unknown[]): unknown => obtenerPago(...a),
    search: jest.fn(),
  })),
  PaymentRefund: jest.fn().mockImplementation(() => ({
    create: (...a: unknown[]): unknown => crearReintegro(...a),
  })),
}));

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

/** Los errores del SDK de Mercado Pago son objetos planos con `status`. */
const errorDelSdk = (status: number, message = 'falló') => ({
  message,
  error: 'bad_request',
  status,
  cause: [{ code: 1, description: message }],
});

describe('clasificarErrorDeMercadoPago', () => {
  it.each([400, 404, 409, 422])('un %i es un rechazo de negocio', (status) => {
    expect(clasificarErrorDeMercadoPago(errorDelSdk(status))).toBe('business');
  });
  it.each([401, 403])('un %i es la credencial rechazada', (status) => {
    expect(clasificarErrorDeMercadoPago(errorDelSdk(status))).toBe('rejected');
  });
  it.each([408, 429, 500, 502, 503])(
    'un %i es una falla del servicio',
    (status) => {
      expect(clasificarErrorDeMercadoPago(errorDelSdk(status))).toBe('error');
    },
  );
  it('un plazo vencido es timeout y un error sin estado es falla', () => {
    expect(clasificarErrorDeMercadoPago({ name: 'TimeoutError' })).toBe(
      'timeout',
    );
    expect(clasificarErrorDeMercadoPago(new Error('red'))).toBe('error');
  });
});

describe('MercadoPagoAdapter observado: aislamiento entre empresas', () => {
  const resolveById = jest.fn();
  const armar = () => {
    const t = crearObservadaDePrueba();
    const cuenta = (distributorId: string | null) =>
      resolveById.mockResolvedValue({
        accessToken: 'token-secreto',
        webhookSecret: 's',
        source: distributorId ? 'own' : 'system',
        credentialId: distributorId ? 'c1' : null,
        distributorId,
      });
    const adapter = new MercadoPagoAdapter(
      { get: () => '' } as unknown as ConfigService,
      { resolveById } as unknown as MercadoPagoCredentialsService,
      t.obs,
    );
    return { t, adapter, cuenta };
  };

  beforeEach(() => jest.clearAllMocks());

  it('la credencial de A rechazada se cuenta en A y no aparece en B ni en la plataforma', async () => {
    const { t, adapter, cuenta } = armar();
    cuenta(A);
    obtenerPago.mockRejectedValueOnce(errorDelSdk(401, 'invalid_token'));
    await expect(adapter.getPayment('123', 'c1')).rejects.toBeDefined();
    cuenta(B);
    obtenerPago.mockResolvedValueOnce({ id: 9, external_reference: 'o' });
    await adapter.getPayment('456', 'c2').catch(() => undefined);
    cuenta(null);
    obtenerPago.mockResolvedValueOnce({ id: 10, external_reference: 'o' });
    await adapter.getPayment('789').catch(() => undefined);

    const filas = await t.llamadas();
    const de = (clave: string) => filas.find((f) => f.distributorKey === clave);
    expect(de(A)).toMatchObject({ calls: 1, rejected: 1, errors: 0 });
    expect(de(B)).toMatchObject({ rejected: 0, errors: 0 });
    expect(de(SIN_EMPRESA)).toMatchObject({ rejected: 0, errors: 0 });
    const eventos = t.eventos();
    expect(eventos).toHaveLength(1);
    expect(eventos[0]).toMatchObject({
      kind: 'credential_rejected',
      distributorId: A,
      refType: 'payment',
      refId: '123',
    });
    expect(JSON.stringify(eventos)).not.toContain('token-secreto');
  });

  it('un pago inexistente (404) no es falla de la integración', async () => {
    const { t, adapter, cuenta } = armar();
    cuenta(A);
    obtenerPago.mockRejectedValueOnce(errorDelSdk(404, 'Payment not found'));
    await expect(adapter.getPayment('1', 'c1')).rejects.toBeDefined();
    expect(await t.llamadas()).toEqual([
      expect.objectContaining({ calls: 1, errors: 0, rejected: 0 }),
    ]);
    expect(t.eventos()).toHaveLength(0);
  });

  it('un 500 es una falla de esa empresa, con el cuerpo saneado en el evento', async () => {
    const { t, adapter, cuenta } = armar();
    cuenta(A);
    crearReintegro.mockRejectedValueOnce(
      errorDelSdk(
        500,
        'boom https://api.mercadopago.com/v1/payments/1?access_token=APP_USR-123456 juan@correo.com',
      ),
    );
    await expect(
      adapter.refundPayment({
        gatewayPaymentId: '1',
        amount: 10,
        idempotencyKey: 'k',
        credentialId: 'c1',
      } as never),
    ).rejects.toBeDefined();
    expect(await t.llamadas()).toEqual([
      expect.objectContaining({
        operation: 'refund_create',
        distributorKey: A,
        errors: 1,
      }),
    ]);
    const [evento] = t.eventos();
    expect(evento.kind).toBe('call_failed');
    expect(`${evento.error} ${evento.responseExcerpt}`).not.toMatch(
      /APP_USR|juan@correo|access_token=/,
    );
  });

  it('crear la preferencia se atribuye al pedido y a la empresa dueña de la cuenta', async () => {
    const { t, adapter, cuenta } = armar();
    cuenta(A);
    resolveById.mockClear();
    const resolve = jest.fn().mockResolvedValue({
      accessToken: 't',
      webhookSecret: 's',
      source: 'own',
      credentialId: 'c1',
      distributorId: A,
    });
    const conResolve = new MercadoPagoAdapter(
      { get: () => '' } as unknown as ConfigService,
      { resolve } as unknown as MercadoPagoCredentialsService,
      t.obs,
    );
    crearPreferencia.mockResolvedValueOnce({ init_point: 'u', id: 'p1' });
    await conResolve.createCheckout({
      orderId: 'o-1',
      distributorId: A,
      items: [],
      payer: {},
    } as never);
    expect(await t.llamadas()).toEqual([
      expect.objectContaining({
        operation: 'preference_create',
        distributorKey: A,
        calls: 1,
      }),
    ]);
    void adapter;
  });
});
