import { Reflector } from '@nestjs/core';
import { DeliveryCodeV3Controller } from '../../order/delivery-code-v3.controller';
import { OrderPaymentV2Controller } from '../../order/order-payment-v2.controller';
import { OrderController } from '../../order/order.controller';
import { ClaimsController } from '../../claims/claims.controller';
import { MyRefundsController } from '../../payments/presentation/my-refunds.controller';
import { ADMITE_CLIENTE_VETADO_KEY } from '../../common/decorators/admite-cliente-vetado.decorator';

/**
 * Qué rutas del cliente NO corta el veto aunque llegue el `X-Distributor` de
 * la empresa que lo vetó: lo que ya tiene con ella (leer sus pedidos, el
 * código de entrega, el pago y los reintegros; cancelar; reclamar). Todo lo
 * que sería comprar o cambiar el pedido sigue cortado.
 */
describe('rutas que admiten a un cliente vetado', () => {
  const reflector = new Reflector();
  const admite = (
    clase: { prototype: object },
    metodo: string,
  ): boolean | undefined =>
    reflector.getAllAndOverride<boolean | undefined>(
      ADMITE_CLIENTE_VETADO_KEY,
      [
        Object.getOwnPropertyDescriptor(clase.prototype, metodo)
          ?.value as () => void,
        clase as () => void,
      ],
    );

  it.each([
    ['GET /orders/:id', OrderController, 'findOne'],
    ['GET /orders/:id/status-history', OrderController, 'statusHistory'],
    ['GET /orders/:id/driver-photo', OrderController, 'getDriverPhoto'],
    ['GET /orders/customer/:customerId', OrderController, 'findByCustomer'],
    [
      'GET /v3/orders/:id/delivery-code',
      DeliveryCodeV3Controller,
      'getDeliveryCode',
    ],
    ['GET /v2/orders/:id/payment', OrderPaymentV2Controller, 'deUno'],
    ['GET /orders/:id/refunds/mine', MyRefundsController, 'delPedido'],
    ['PATCH /orders/:id/cancel', OrderController, 'cancel'],
  ] as const)('%s: el veto no la corta', (_ruta, clase, metodo) => {
    expect(admite(clase, metodo)).toBe(true);
  });

  it('los reclamos del cliente: el controller entero', () => {
    expect(admite(ClaimsController, 'create')).toBe(true);
  });

  it.each([
    ['PATCH /orders/:id (editar)', 'update'],
    ['PATCH /orders/:id/address', 'changeAddress'],
    ['PATCH /orders/:id/receiver', 'setReceiver'],
    ['POST /orders', 'create'],
    ['POST /orders/quote', 'quote'],
  ])('%s: sigue cortada', (_ruta, metodo) => {
    expect(admite(OrderController, metodo)).toBeUndefined();
  });
});
