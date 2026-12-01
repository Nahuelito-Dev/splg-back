import { OrderStatus, PaymentStatus } from '../entities/order.entity';
import {
  destinoDelPagoAprobado,
  PedidoQueRecibeElPago,
  PagoAprobado,
} from './pago-aprobado';

const pedido = (
  cambios: Partial<PedidoQueRecibeElPago> = {},
): PedidoQueRecibeElPago => ({
  status: OrderStatus.PENDING,
  paymentStatus: PaymentStatus.PENDING,
  gatewayPaymentId: null,
  balanceGatewayPaymentId: null,
  depositPaid: false,
  ...cambios,
});

const pago = (cambios: Partial<PagoAprobado> = {}): PagoAprobado => ({
  id: 'mp-2',
  isDeposit: false,
  isBalance: false,
  ...cambios,
});

/** Una reserva con la seña paga (mp-1) esperando el saldo. */
const conSenaPaga = (cambios: Partial<PedidoQueRecibeElPago> = {}) =>
  pedido({
    status: OrderStatus.RESERVED,
    depositPaid: true,
    gatewayPaymentId: 'mp-1',
    ...cambios,
  });

describe('destinoDelPagoAprobado (discriminador de handleApproved)', () => {
  describe('seña', () => {
    it('la seña de una reserva sin seña paga es la seña', () => {
      expect(
        destinoDelPagoAprobado(
          pedido({ status: OrderStatus.RESERVED }),
          pago({ isDeposit: true }),
        ),
      ).toBe('sena');
    });

    it('un pago sin intento registrado sobre una reserva sin seña también es la seña', () => {
      expect(
        destinoDelPagoAprobado(
          pedido({ status: OrderStatus.RESERVED }),
          pago(),
        ),
      ).toBe('sena');
    });

    it('una segunda seña sobre una reserva con la seña paga es un duplicado', () => {
      expect(
        destinoDelPagoAprobado(conSenaPaga(), pago({ isDeposit: true })),
      ).toBe('duplicado');
    });

    it('el aviso repetido de la misma seña es un reintento, no un duplicado', () => {
      expect(
        destinoDelPagoAprobado(
          conSenaPaga(),
          pago({ id: 'mp-1', isDeposit: true }),
        ),
      ).toBe('reintento');
    });
  });

  describe('saldo', () => {
    it('el saldo sobre una reserva con la seña paga (todavía reservada) es el saldo', () => {
      expect(
        destinoDelPagoAprobado(conSenaPaga(), pago({ isBalance: true })),
      ).toBe('saldo');
    });

    it('el saldo sobre una reserva ya activada (pendiente) es el saldo', () => {
      expect(
        destinoDelPagoAprobado(
          conSenaPaga({ status: OrderStatus.PENDING }),
          pago({ isBalance: true }),
        ),
      ).toBe('saldo');
    });

    it('el saldo NO es un duplicado aunque el pedido ya tenga el id de pago de la seña', () => {
      const r = destinoDelPagoAprobado(
        conSenaPaga(),
        pago({ isBalance: true }),
      );
      expect(r).not.toBe('duplicado');
    });

    it('un segundo saldo con el saldo ya cobrado es un duplicado', () => {
      expect(
        destinoDelPagoAprobado(
          conSenaPaga({
            balanceGatewayPaymentId: 'mp-2',
            paymentStatus: PaymentStatus.PAID,
          }),
          pago({ id: 'mp-3', isBalance: true }),
        ),
      ).toBe('duplicado');
    });

    it('el aviso repetido del saldo es un reintento', () => {
      expect(
        destinoDelPagoAprobado(
          conSenaPaga({
            status: OrderStatus.PENDING,
            balanceGatewayPaymentId: 'mp-2',
            paymentStatus: PaymentStatus.PAID,
          }),
          pago({ id: 'mp-2', isBalance: true }),
        ),
      ).toBe('reintento');
    });

    it('el saldo sin la seña paga es un duplicado (se devuelve)', () => {
      expect(
        destinoDelPagoAprobado(
          pedido({ status: OrderStatus.RESERVED }),
          pago({ isBalance: true }),
        ),
      ).toBe('duplicado');
    });

    it('el saldo sobre un pedido pagado por otro camino es un duplicado', () => {
      expect(
        destinoDelPagoAprobado(
          conSenaPaga({ paymentStatus: PaymentStatus.PAID }),
          pago({ isBalance: true }),
        ),
      ).toBe('duplicado');
    });

    it('el saldo con el chofer en camino (se paga al entregar con el enlace) es el saldo', () => {
      for (const status of [OrderStatus.ACCEPTED, OrderStatus.ON_THE_WAY]) {
        expect(
          destinoDelPagoAprobado(
            conSenaPaga({ status }),
            pago({ isBalance: true }),
          ),
        ).toBe('saldo');
      }
    });

    it('el saldo sobre un pedido entregado sin cobrar es el saldo; ya cobrado (efectivo), un duplicado', () => {
      expect(
        destinoDelPagoAprobado(
          conSenaPaga({ status: OrderStatus.DELIVERED }),
          pago({ isBalance: true }),
        ),
      ).toBe('saldo');
      expect(
        destinoDelPagoAprobado(
          conSenaPaga({
            status: OrderStatus.DELIVERED,
            paymentStatus: PaymentStatus.PAID,
          }),
          pago({ isBalance: true }),
        ),
      ).toBe('duplicado');
    });
  });

  describe('pedido completo', () => {
    it('el pago de un pedido pendiente sin cobrar es el pedido', () => {
      expect(destinoDelPagoAprobado(pedido(), pago())).toBe('pedido');
    });

    it('otro pago sobre un pedido ya cobrado por Mercado Pago es un duplicado', () => {
      expect(
        destinoDelPagoAprobado(pedido({ gatewayPaymentId: 'mp-1' }), pago()),
      ).toBe('duplicado');
    });

    it('un pago sobre un pedido pagado en efectivo es un duplicado', () => {
      expect(
        destinoDelPagoAprobado(
          pedido({ paymentStatus: PaymentStatus.PAID }),
          pago(),
        ),
      ).toBe('duplicado');
    });

    it('el aviso repetido del pago del pedido es un reintento', () => {
      expect(
        destinoDelPagoAprobado(
          pedido({
            gatewayPaymentId: 'mp-2',
            paymentStatus: PaymentStatus.PAID,
          }),
          pago(),
        ),
      ).toBe('reintento');
    });
  });

  describe('pedidos cerrados', () => {
    it('cualquier pago sobre un cancelado se devuelve (también el saldo)', () => {
      expect(
        destinoDelPagoAprobado(
          conSenaPaga({ status: OrderStatus.CANCELLED }),
          pago({ isBalance: true }),
        ),
      ).toBe('sobre_cancelado');
    });

    it('un pago distinto sobre un entregado cobrado por Mercado Pago es un duplicado', () => {
      expect(
        destinoDelPagoAprobado(
          pedido({ status: OrderStatus.DELIVERED, gatewayPaymentId: 'mp-1' }),
          pago(),
        ),
      ).toBe('duplicado');
    });

    it('el saldo repetido de una reserva entregada es un reintento', () => {
      expect(
        destinoDelPagoAprobado(
          conSenaPaga({
            status: OrderStatus.DELIVERED,
            balanceGatewayPaymentId: 'mp-2',
            paymentStatus: PaymentStatus.PAID,
          }),
          pago({ isBalance: true }),
        ),
      ).toBe('reintento');
    });

    it('un entregado sin pago de la pasarela sólo se ignora', () => {
      expect(
        destinoDelPagoAprobado(
          pedido({ status: OrderStatus.DELIVERED }),
          pago(),
        ),
      ).toBe('ignorado');
    });
  });
});
