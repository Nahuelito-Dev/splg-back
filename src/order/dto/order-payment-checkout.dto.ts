import { ApiProperty } from '@nestjs/swagger';

/** El enlace de Mercado Pago para pagar lo que falta del pedido (C3). */
export class OrderPaymentCheckoutResponseDto {
  @ApiProperty({ format: 'uuid' })
  orderId!: string;

  @ApiProperty({
    enum: ['order', 'deposit', 'balance'],
    description:
      'Qué cobra el enlace: `order` el pedido completo, `deposit` la seña de la reserva, `balance` el saldo de la reserva con la seña paga',
  })
  chargeKind!: 'order' | 'deposit' | 'balance';

  @ApiProperty({
    example: '13950.00',
    description:
      'Importe del enlace en pesos, con 2 decimales (lo calcula el back: el total, la seña, o el total menos la seña)',
  })
  amount!: string;

  @ApiProperty({
    example: 'https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=123',
    description: 'Enlace de Checkout Pro para pagar',
  })
  paymentUrl!: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description:
      'Hasta cuándo se puede pagar: el vencimiento del pedido (pedido común), del plazo de la seña sin pasar el día agendado (seña), o los minutos del pago online desde que se pide el enlace (saldo, que se paga al entregar y no vence con el día agendado)',
  })
  expiresAt!: Date;

  @ApiProperty({
    description:
      '`true`: ya había un enlace vigente de esa etapa y se devolvió ése, sin armar otro',
  })
  reused!: boolean;
}
