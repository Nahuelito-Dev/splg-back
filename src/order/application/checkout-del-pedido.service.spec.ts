import { CheckoutDelPedidoService } from './checkout-del-pedido.service';
import {
  Order,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
} from '../entities/order.entity';

/**
 * El enlace del saldo de una reserva con la seña paga (el endpoint tiene su matriz HTTP
 * en `order-payment-v3.http.spec.ts`): el saldo se paga al entregar, así que el enlace
 * no vence con el día agendado.
 */
describe('CheckoutDelPedidoService · saldo de la reserva', () => {
  const reserva = {
    orderId: 'r-1',
    distributorId: 'd1',
    customerId: 'cli-1',
    status: OrderStatus.RESERVED,
    paymentMethod: PaymentMethod.MERCADOPAGO,
    paymentStatus: PaymentStatus.PENDING,
    paymentFraudHold: false,
    totalAmount: 27900,
    depositAmount: 13950,
    depositPaid: true,
    gatewayPaymentId: 'mp-sena',
    balanceGatewayPaymentId: null,
    createdAt: new Date(),
    scheduledDate: '2030-01-10',
    items: [],
    customer: { email: 'c@t.com', fullName: 'C', phoneNumber: null },
    address: {
      street: 'S 1',
      city: 'X',
      postalCode: null,
      floor: null,
      apartment: null,
    },
  } as unknown as Order;

  const armar = () => {
    const orders = { findByIdFull: jest.fn().mockResolvedValue(reserva) };
    const payments = {
      checkoutDeLaEtapa: jest.fn().mockResolvedValue(null),
      createCheckout: jest
        .fn()
        .mockResolvedValue({ initPoint: 'https://mp.test/saldo' }),
      cerrarCheckoutsDelPedido: jest.fn().mockResolvedValue(undefined),
    };
    const queryRunner = {
      connect: jest.fn(),
      startTransaction: jest.fn(),
      commitTransaction: jest.fn(),
      rollbackTransaction: jest.fn(),
      release: jest.fn(),
      isTransactionActive: true,
      manager: {
        createQueryBuilder: () => ({
          setLock: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          getOne: () => Promise.resolve({ ...reserva }),
        }),
      },
    };
    const service = new CheckoutDelPedidoService(
      { createQueryRunner: () => queryRunner } as never,
      orders as never,
      payments as never,
      { resolverCobro: jest.fn().mockResolvedValue('libre') } as never,
      {
        getOrThrow: (k: string) =>
          k === 'RESERVATION_DEPOSIT_TTL_HOURS' ? 48 : 60,
      } as never,
    );
    return { service, payments, orders };
  };

  it('arma el checkout del saldo (total - seña) y cierra el de la seña', async () => {
    const { service, payments } = armar();

    const r = await service.generar('r-1');

    expect(r).toMatchObject({
      chargeKind: 'balance',
      amount: '13950.00',
      paymentUrl: 'https://mp.test/saldo',
      reused: false,
    });
    expect(payments.createCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ isBalance: true, amount: 13950 }),
    );
    expect(payments.cerrarCheckoutsDelPedido).toHaveBeenCalledWith('r-1', true);
  });

  it('con el día agendado ya pasado igual da el enlace del saldo: dura los minutos del pago online desde ahora', async () => {
    const { service, orders, payments } = armar();
    orders.findByIdFull.mockResolvedValue({
      ...reserva,
      status: OrderStatus.PENDING,
      scheduledDate: '2020-01-10',
    });
    const antes = Date.now();

    const r = await service.generar('r-1');

    expect(r.chargeKind).toBe('balance');
    expect(r.expiresAt.getTime()).toBeGreaterThanOrEqual(antes + 59 * 60_000);
    expect(r.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 61 * 60_000);
    expect(payments.createCheckout).toHaveBeenCalled();
  });

  it('con el pedido ya pagado no arma nada (409)', async () => {
    const { service, payments, orders } = armar();
    orders.findByIdFull.mockResolvedValue({
      ...reserva,
      paymentStatus: PaymentStatus.PAID,
    });
    await expect(service.generar('r-1')).rejects.toMatchObject({ status: 409 });
    expect(payments.createCheckout).not.toHaveBeenCalled();
  });
});
