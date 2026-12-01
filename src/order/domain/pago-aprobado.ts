import { OrderStatus, PaymentStatus } from '../entities/order.entity';

/**
 * Qué hacer con un pago aprobado de la pasarela sobre un pedido (decidido con el
 * pedido bloqueado):
 *  - `sobre_cancelado`: el pedido ya se canceló: se devuelve lo cobrado.
 *  - `reintento`: es el mismo pago que ya se aplicó (la seña o el saldo, o el pago del
 *    pedido): no se hace nada.
 *  - `ignorado`: pedido cerrado sin un pago de la pasarela al que compararlo: sólo log.
 *  - `duplicado`: un cobro de más (el pedido o esa etapa ya estaban pagos): se devuelve
 *    ESE pago.
 *  - `sena`: paga la seña de una reserva.
 *  - `saldo`: paga el saldo de una reserva con la seña paga (al entregar, con el enlace
 *    de Mercado Pago): el pedido queda pagado. Sobre un pedido ya cobrado es `duplicado`.
 *  - `pedido`: paga el pedido completo.
 */
export type DestinoDelPagoAprobado =
  | 'sobre_cancelado'
  | 'reintento'
  | 'ignorado'
  | 'duplicado'
  | 'sena'
  | 'saldo'
  | 'pedido';

export interface PedidoQueRecibeElPago {
  status: OrderStatus | `${OrderStatus}`;
  paymentStatus: PaymentStatus | `${PaymentStatus}`;
  gatewayPaymentId: string | null;
  balanceGatewayPaymentId: string | null;
  depositPaid: boolean;
}

export interface PagoAprobado {
  /** Id del pago en la pasarela. */
  id: string;
  /** El intento del registro de cobros que tomó el pago es el de la seña. */
  isDeposit: boolean;
  /** El intento del registro de cobros que tomó el pago es el del saldo. */
  isBalance: boolean;
}

/**
 * El discriminador de `ConfirmPaymentUseCase.handleApproved`. Distingue la seña, el
 * saldo y un cobro duplicado real: el saldo llega sobre un pedido que YA tiene
 * `gatewayPaymentId` (el de la seña), así que «tiene id de pago» no alcanza para
 * decir «duplicado».
 */
export function destinoDelPagoAprobado(
  pedido: PedidoQueRecibeElPago,
  pago: PagoAprobado,
): DestinoDelPagoAprobado {
  if (pedido.status === OrderStatus.CANCELLED) return 'sobre_cancelado';
  if (
    pago.id === pedido.gatewayPaymentId ||
    pago.id === pedido.balanceGatewayPaymentId
  ) {
    return 'reintento';
  }
  if (pedido.status === OrderStatus.DELIVERED && !pago.isBalance) {
    return pedido.gatewayPaymentId ? 'duplicado' : 'ignorado';
  }

  if (pago.isBalance) {
    // El saldo se paga al entregar: con el enlace de Mercado Pago antes, en la puerta o
    // hasta después de la entrega si el chofer todavía no cobró: vale en cualquier etapa
    // (la cancelación ya se resolvió arriba). Sobre un pedido ya cobrado (p. ej. en
    // efectivo) es un cobro de más.
    const esperaElSaldo =
      pedido.depositPaid &&
      !pedido.balanceGatewayPaymentId &&
      pedido.paymentStatus !== PaymentStatus.PAID;
    return esperaElSaldo ? 'saldo' : 'duplicado';
  }

  if (pago.isDeposit) {
    return pedido.gatewayPaymentId ? 'duplicado' : 'sena';
  }

  if (pedido.status === OrderStatus.RESERVED) {
    // Un pago sin intento de seña registrado (cuenta del sistema) sobre una reserva
    // sin seña: es la seña, como siempre.
    return !pedido.depositPaid && !pedido.gatewayPaymentId
      ? 'sena'
      : 'duplicado';
  }
  if (pedido.paymentStatus === PaymentStatus.PAID || pedido.gatewayPaymentId) {
    return 'duplicado';
  }
  return 'pedido';
}
