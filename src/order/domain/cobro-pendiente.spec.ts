import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
} from '../entities/order.entity';
import {
  cobroPendiente,
  PedidoACobrar,
  senaCubreElTotal,
  vencimientoDelCobro,
} from './cobro-pendiente';

const base = (cambios: Partial<PedidoACobrar> = {}): PedidoACobrar => ({
  status: OrderStatus.PENDING,
  paymentMethod: PaymentMethod.MERCADOPAGO,
  paymentStatus: PaymentStatus.PENDING,
  totalAmount: 27900,
  depositAmount: 0,
  depositPaid: false,
  gatewayPaymentId: null,
  createdAt: new Date('2026-11-28T12:00:00.000Z'),
  scheduledDate: null,
  ...cambios,
});

const reserva = (cambios: Partial<PedidoACobrar> = {}) =>
  base({
    status: OrderStatus.RESERVED,
    depositAmount: 13950,
    scheduledDate: '2026-11-30',
    ...cambios,
  });

describe('cobroPendiente', () => {
  it('un pedido común pendiente cobra el total', () => {
    const c = cobroPendiente(base());
    expect(c?.tipo).toBe('order');
    expect(c?.monto.toFixed(2)).toBe('27900.00');
  });

  it('una reserva sin seña paga cobra la seña', () => {
    const c = cobroPendiente(reserva());
    expect(c?.tipo).toBe('deposit');
    expect(c?.monto.toFixed(2)).toBe('13950.00');
  });

  it('una reserva con la seña paga cobra el saldo con decimal exacto', () => {
    const c = cobroPendiente(
      reserva({
        totalAmount: '27900.10',
        depositAmount: '13950.05',
        depositPaid: true,
        gatewayPaymentId: 'mp-1',
      }),
    );
    expect(c?.tipo).toBe('balance');
    expect(c?.monto.toFixed(2)).toBe('13950.05');
  });

  it('el saldo se cobra también con la reserva ya activada', () => {
    expect(
      cobroPendiente(
        reserva({
          status: OrderStatus.PENDING,
          depositPaid: true,
          gatewayPaymentId: 'mp-1',
        }),
      )?.tipo,
    ).toBe('balance');
  });

  it('el saldo también se paga con el chofer en camino y entregado sin cobrar; cobrado o cancelado, no', () => {
    const conSena = reserva({ depositPaid: true, gatewayPaymentId: 'mp-1' });
    for (const status of [
      OrderStatus.ACCEPTED,
      OrderStatus.ON_THE_WAY,
      OrderStatus.DELIVERED,
    ]) {
      expect(cobroPendiente({ ...conSena, status })?.tipo).toBe('balance');
    }
    expect(
      cobroPendiente({
        ...conSena,
        status: OrderStatus.DELIVERED,
        paymentStatus: PaymentStatus.UNPAID,
      }),
    ).toBeNull();
    expect(
      cobroPendiente({
        ...conSena,
        status: OrderStatus.DELIVERED,
        paymentStatus: PaymentStatus.PAID,
      }),
    ).toBeNull();
    expect(
      cobroPendiente({ ...conSena, status: OrderStatus.CANCELLED }),
    ).toBeNull();
  });

  it('una seña que cubre el total no deja saldo', () => {
    expect(
      cobroPendiente(
        reserva({
          depositAmount: 27900,
          depositPaid: true,
          gatewayPaymentId: 'mp-1',
        }),
      ),
    ).toBeNull();
  });

  it.each([
    ['pagado', base({ paymentStatus: PaymentStatus.PAID })],
    ['de efectivo', base({ paymentMethod: PaymentMethod.CASH })],
    ['cancelado', base({ status: OrderStatus.CANCELLED })],
    ['en reparto', base({ status: OrderStatus.ACCEPTED })],
    ['con pago de la pasarela', base({ gatewayPaymentId: 'mp-1' })],
    ['activada sin seña', reserva({ status: OrderStatus.PENDING })],
  ])('nada que cobrar: %s', (_caso, pedido) => {
    expect(cobroPendiente(pedido)).toBeNull();
  });
});

describe('senaCubreElTotal', () => {
  it('sin seña (pedido común) no cubre nada', () => {
    expect(senaCubreElTotal({ totalAmount: 100, depositAmount: 0 })).toBe(
      false,
    );
  });
  it('seña igual al total sí', () => {
    expect(senaCubreElTotal({ totalAmount: 100, depositAmount: 100 })).toBe(
      true,
    );
  });
  it('seña menor al total no', () => {
    expect(senaCubreElTotal({ totalAmount: 100, depositAmount: 99.99 })).toBe(
      false,
    );
  });
});

describe('vencimientoDelCobro', () => {
  const plazos = { minutosDelPedido: 60, horasDeLaSena: 48 };
  const alta = new Date('2026-11-28T12:00:00.000Z');

  it('el pedido común vence a los minutos del pago online desde el alta', () => {
    expect(
      vencimientoDelCobro('order', { createdAt: alta }, plazos).toISOString(),
    ).toBe('2026-11-28T13:00:00.000Z');
  });

  it('la seña vence con su plazo si el día agendado termina después', () => {
    expect(
      vencimientoDelCobro(
        'deposit',
        { createdAt: alta, scheduledDate: '2026-12-05' },
        plazos,
      ).toISOString(),
    ).toBe('2026-11-30T12:00:00.000Z');
  });

  it('la seña no vence después del fin del día agendado (≤ fecha agendada)', () => {
    // 29/11 23:59:59.999 hora argentina = 30/11 02:59:59.999 UTC, antes de las 48 h.
    expect(
      vencimientoDelCobro(
        'deposit',
        { createdAt: alta, scheduledDate: '2026-11-29' },
        plazos,
      ).toISOString(),
    ).toBe('2026-11-30T02:59:59.999Z');
  });

  it('el saldo NO vence con el día agendado: dura el plazo del pedido desde que se pide el enlace', () => {
    const ahora = new Date('2026-12-10T10:00:00.000Z');
    expect(
      vencimientoDelCobro(
        'balance',
        { createdAt: alta, scheduledDate: '2026-12-05' },
        plazos,
        ahora,
      ).toISOString(),
    ).toBe('2026-12-10T11:00:00.000Z');
  });

  it('el saldo sin día agendado tiene el mismo plazo', () => {
    const ahora = new Date('2026-11-29T10:00:00.000Z');
    expect(
      vencimientoDelCobro(
        'balance',
        { createdAt: alta },
        plazos,
        ahora,
      ).toISOString(),
    ).toBe('2026-11-29T11:00:00.000Z');
  });
});
