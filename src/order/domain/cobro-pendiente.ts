import Decimal from 'decimal.js';
import { finDelDiaArgentino } from '../../common/utils/dias-argentina';
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
} from '../entities/order.entity';
import { saldoTrasLaSena, totalDeBase } from './deposit-cap';

/**
 * Qué cobra un checkout de Mercado Pago de un pedido:
 *  - `order`: el pedido completo (pedido común);
 *  - `deposit`: la seña de una reserva;
 *  - `balance`: el saldo de una reserva con la seña paga (total menos seña). Se paga al
 *    entregar: en efectivo al chofer, o con un enlace de Mercado Pago si el cliente lo
 *    pide (no es condición para que la reserva salga a reparto).
 */
export type TipoDeCobro = 'order' | 'deposit' | 'balance';

/** Lo mínimo del pedido para saber qué falta cobrar por Mercado Pago. */
export interface PedidoACobrar {
  status: OrderStatus | `${OrderStatus}`;
  paymentMethod: PaymentMethod | `${PaymentMethod}`;
  paymentStatus: PaymentStatus | `${PaymentStatus}`;
  totalAmount: Decimal.Value;
  depositAmount: Decimal.Value;
  depositPaid: boolean;
  gatewayPaymentId: string | null;
  createdAt: Date;
  scheduledDate?: string | null;
}

export interface CobroPendiente {
  tipo: TipoDeCobro;
  /** Lo que se cobra, a 2 decimales (lo calcula el back, nunca el cliente). */
  monto: Decimal;
}

/**
 * ¿Es una reserva? Tiene seña o nació como reserva (con fecha agendada y seña). Un
 * pedido común no tiene seña.
 */
const tieneSena = (p: PedidoACobrar): boolean =>
  totalDeBase(p.depositAmount ?? 0).gt(0);

/**
 * ¿Se puede cobrar por Mercado Pago un pedido ya entregado? Sólo el saldo de una reserva
 * (se paga al entregar) y mientras el pago siga pendiente; el pedido común y la seña no.
 */
export function entregadoSePuedeCobrar(
  tipo: TipoDeCobro,
  paymentStatus: PaymentStatus | `${PaymentStatus}`,
): boolean {
  return tipo === 'balance' && paymentStatus === PaymentStatus.PENDING;
}

/**
 * Lo que falta cobrar por Mercado Pago, o `null` si no hay nada que cobrar online
 * (no es de Mercado Pago, ya está pago, ya no está vivo). La regla:
 *  - una reserva sin seña paga cobra la seña;
 *  - una reserva con la seña paga y saldo mayor a cero cobra el saldo (en cualquier
 *    etapa menos cancelada, y entregada sólo si todavía no se cobró);
 *  - un pedido común pendiente, sin pago de la pasarela, cobra el total.
 */
export function cobroPendiente(p: PedidoACobrar): CobroPendiente | null {
  if (p.paymentMethod !== PaymentMethod.MERCADOPAGO) return null;
  if (p.paymentStatus === PaymentStatus.PAID) return null;
  const vivo =
    p.status === OrderStatus.PENDING || p.status === OrderStatus.RESERVED;
  // El saldo se paga al entregar: el enlace sirve mientras el pedido no esté cancelado
  // ni cobrado, también con el chofer en camino o ya entregado sin cobrar.
  const saldoPagable =
    p.depositPaid &&
    tieneSena(p) &&
    p.status !== OrderStatus.CANCELLED &&
    (p.status !== OrderStatus.DELIVERED ||
      entregadoSePuedeCobrar('balance', p.paymentStatus));
  if (!vivo && !saldoPagable) return null;

  if (tieneSena(p)) {
    if (!p.depositPaid) {
      return p.status === OrderStatus.RESERVED
        ? { tipo: 'deposit', monto: totalDeBase(p.depositAmount) }
        : null;
    }
    const saldo = saldoTrasLaSena(p.totalAmount, p.depositAmount);
    return saldo.gt(0) ? { tipo: 'balance', monto: saldo } : null;
  }

  if (p.status !== OrderStatus.PENDING || p.gatewayPaymentId) return null;
  return { tipo: 'order', monto: totalDeBase(p.totalAmount) };
}

/**
 * ¿La seña de esta reserva cubre el total? Entonces no hay saldo que cobrar: al
 * aprobarse la seña el pedido queda pagado. Sin seña (pedido común) es `false`.
 */
export function senaCubreElTotal(p: {
  totalAmount: Decimal.Value;
  depositAmount: Decimal.Value;
}): boolean {
  const sena = totalDeBase(p.depositAmount ?? 0);
  return sena.gt(0) && !saldoTrasLaSena(p.totalAmount ?? 0, sena).gt(0);
}

/** Plazos de pago (los mismos parámetros que usa el vencimiento de los pedidos). */
export interface PlazosDelCobro {
  /** `ORDER_MERCADOPAGO_PENDING_TTL_MINUTES`. */
  minutosDelPedido: number;
  /** `RESERVATION_DEPOSIT_TTL_HOURS`. */
  horasDeLaSena: number;
}

/**
 * Hasta cuándo se puede pagar cada cobro (el enlace no puede vivir más que el
 * pedido):
 *  - pedido común: el alta más los minutos del pago online;
 *  - seña: el alta más las horas de la seña, pero nunca después del fin del día
 *    agendado (una reserva sin seña ese día ya no se puede activar);
 *  - saldo: los minutos del pago online desde que se pide el enlace. El saldo se paga
 *    al entregar y no hay un día límite: el enlace se pide cuando el cliente lo va a
 *    pagar, dura lo mismo que el de un pedido común y, si vence, se pide otro (el
 *    endpoint es idempotente y reusa el vigente).
 */
export function vencimientoDelCobro(
  tipo: TipoDeCobro,
  pedido: { createdAt: Date; scheduledDate?: string | null },
  plazos: PlazosDelCobro,
  ahora: Date = new Date(),
): Date {
  if (tipo === 'order') {
    return new Date(
      pedido.createdAt.getTime() + plazos.minutosDelPedido * 60 * 1000,
    );
  }
  if (tipo === 'deposit') {
    const finDelDia = pedido.scheduledDate
      ? finDelDiaArgentino(pedido.scheduledDate)
      : null;
    const porPlazo = new Date(
      pedido.createdAt.getTime() + plazos.horasDeLaSena * 3600 * 1000,
    );
    return finDelDia && finDelDia < porPlazo ? finDelDia : porPlazo;
  }
  return new Date(ahora.getTime() + plazos.minutosDelPedido * 60 * 1000);
}
