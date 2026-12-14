import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { MercadoPagoCredentialsService } from '../../distributor/mercadopago-credentials.service';
import { crearObservadaDePrueba } from '../../observability/integraciones/testing/observada-de-prueba';
import { PaymentsService } from '../application/payments.service';
import { MercadoPagoWebhookController } from './mercadopago-webhook.controller';

const A = '11111111-1111-4111-8111-111111111111';
const CUENTA_A = '33333333-3333-4333-8333-333333333333';

describe('MercadoPagoWebhookController: bitácora de la integración', () => {
  let verificar: jest.Mock;
  let emitAsync: jest.Mock;
  let guardar: jest.Mock;
  let duenio: jest.Mock;

  const armar = (conObservadora = true) => {
    const t = crearObservadaDePrueba();
    const controller = new MercadoPagoWebhookController(
      { verifyWebhookSignature: verificar } as unknown as PaymentsService,
      { emitAsync } as unknown as EventEmitter2,
      { guardar, procesarEnSegundoPlano: jest.fn() } as never,
      conObservadora ? t.obs : undefined,
      {
        distribuidoraDeLaCuenta: duenio,
      } as unknown as MercadoPagoCredentialsService,
    );
    return { t, controller };
  };

  beforeEach(() => {
    verificar = jest.fn().mockResolvedValue('valida');
    emitAsync = jest.fn().mockResolvedValue([]);
    guardar = jest.fn().mockResolvedValue(undefined);
    duenio = jest.fn().mockResolvedValue(A);
  });

  it('una firma inválida queda como invalid_signature, sin vincular, y sigue contestando 401', async () => {
    verificar.mockResolvedValue('invalida');
    const { t, controller } = armar();
    await expect(
      controller.handle(
        { type: 'payment', 'data.id': '99', account: CUENTA_A },
        undefined,
        'trucha',
        'r1',
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(t.eventos()).toEqual([
      expect.objectContaining({
        kind: 'webhook_received',
        operation: 'webhook_in',
        outcome: 'invalid_signature',
        linked: false,
        distributorId: null,
        httpStatus: 401,
        refType: null,
        refId: null,
      }),
    ]);
    // Una firma inválida nunca se le atribuye a la empresa de la cuenta que dice.
    expect(duenio).not.toHaveBeenCalled();
    expect(emitAsync).not.toHaveBeenCalled();
  });

  it('una firma que no se pudo verificar queda como error y sigue contestando 503', async () => {
    verificar.mockResolvedValue('no_verificable');
    const { t, controller } = armar();
    await expect(
      controller.handle(
        { type: 'payment', 'data.id': '99' },
        undefined,
        's',
        'r',
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(t.eventos()[0]).toMatchObject({ outcome: 'error', httpStatus: 503 });
  });

  it('un aviso de pago válido queda recibido, vinculado a la empresa de la cuenta y con el pago como referencia', async () => {
    const { t, controller } = armar();
    await expect(
      controller.handle(
        { type: 'payment', 'data.id': '12345', account: CUENTA_A },
        undefined,
        's',
        'r',
      ),
    ).resolves.toEqual({ received: true });
    expect(duenio).toHaveBeenCalledWith(CUENTA_A);
    expect(t.eventos()).toEqual([
      expect.objectContaining({
        outcome: 'ok',
        linked: true,
        distributorId: A,
        refType: 'payment',
        refId: '12345',
        httpStatus: 200,
      }),
    ]);
  });

  it('con la cuenta del sistema queda vinculado a la plataforma (sin empresa)', async () => {
    const { t, controller } = armar();
    await controller.handle(
      { type: 'payment', 'data.id': '1' },
      undefined,
      's',
      'r',
    );
    expect(duenio).not.toHaveBeenCalled();
    expect(t.eventos()[0]).toMatchObject({ linked: true, distributorId: null });
  });

  it('el mismo aviso otra vez queda como duplicate', async () => {
    const { t, controller } = armar();
    const aviso = { type: 'payment', 'data.id': '777' };
    await controller.handle(aviso, undefined, 's', 'r');
    await controller.handle(aviso, undefined, 's', 'r');
    expect(t.eventos().map((e) => e.outcome)).toEqual(['ok', 'duplicate']);
  });

  it('un tipo de aviso que no se procesa queda como ignored', async () => {
    const { t, controller } = armar();
    await controller.handle(
      { type: 'merchant_order', 'data.id': '5' },
      undefined,
      's',
      'r',
    );
    expect(t.eventos()[0].outcome).toBe('ignored');
  });

  it('un contracargo cuenta como procesado', async () => {
    const { t, controller } = armar();
    await controller.handle(
      { type: 'topic_chargebacks_wh', 'data.id': '5' },
      undefined,
      's',
      'r',
    );
    expect(t.eventos()[0].outcome).toBe('ok');
  });

  it('un aviso que no se pudo procesar queda como error y sigue pidiendo el reintento', async () => {
    emitAsync.mockRejectedValue(new Error('base caída'));
    const { t, controller } = armar();
    await expect(
      controller.handle(
        { type: 'payment', 'data.id': '1' },
        undefined,
        's',
        'r',
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(t.eventos()[0]).toMatchObject({ outcome: 'error', httpStatus: 503 });
  });

  it('una alerta de fraude guardada queda recibida; si no se pudo guardar, error', async () => {
    const { t, controller } = armar();
    const cuerpo = { data: { payment_id: 888 } };
    await controller.handle(
      { type: 'stop_delivery_op_wh', 'data.id': 'aviso-1' },
      cuerpo,
      's',
      'r',
    );
    expect(t.eventos()[0]).toMatchObject({ outcome: 'ok', refId: '888' });
    guardar.mockRejectedValueOnce(new Error('base caída'));
    await expect(
      controller.handle(
        { type: 'stop_delivery_op_wh', 'data.id': 'aviso-2' },
        cuerpo,
        's',
        'r',
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(t.eventos()[1]).toMatchObject({ outcome: 'error', httpStatus: 503 });
  });

  it('un fallo al registrar nunca cambia lo que se le contesta a Mercado Pago', async () => {
    duenio.mockRejectedValue(new Error('base caída'));
    const { controller } = armar();
    await expect(
      controller.handle(
        { type: 'payment', 'data.id': '1', account: CUENTA_A },
        undefined,
        's',
        'r',
      ),
    ).resolves.toEqual({ received: true });
  });

  it('sin observadora responde igual', async () => {
    const { controller } = armar(false);
    await expect(
      controller.handle(
        { type: 'payment', 'data.id': '1' },
        undefined,
        's',
        'r',
      ),
    ).resolves.toEqual({ received: true });
  });
});
