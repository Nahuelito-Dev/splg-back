import { Controller, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { RoleType } from '../common/constants/role-type.enum';
import { Auth } from '../common/decorators/auth.decorator';
import { CurrentDistributor } from '../common/decorators/current-distributor.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { Idempotent } from '../common/decorators/idempotent.decorator';
import { Permiso } from '../common/decorators/permiso.decorator';
import { CheckoutDelPedidoService } from './application/checkout-del-pedido.service';
import { OrderPaymentCheckoutResponseDto } from './dto/order-payment-checkout.dto';
import { OrderService } from './order.service';

/** Checkout de Mercado Pago de un pedido fuera del alta (API v3, C3). */
@ApiTags('Pedidos · Estado del pago (v3)')
@Controller({ path: 'orders', version: '3' })
export class OrderPaymentV3Controller {
  constructor(
    private readonly orders: OrderService,
    private readonly checkouts: CheckoutDelPedidoService,
  ) {}

  @Post(':id/payment/checkout')
  @Idempotent({ sinCuerpo: true })
  @Permiso('pedidos.gestionar')
  @Auth(RoleType.CUSTOMER, RoleType.ADMIN, RoleType.SUPER_ADMIN)
  @ApiOperation({
    summary: 'Generar el enlace de Mercado Pago de lo que falta pagar',
    description:
      'Devuelve el enlace de Checkout Pro de lo que el pedido tiene pendiente de cobro por Mercado Pago, según su estado: el pedido completo (`order`), la seña de una reserva (`deposit`) o el saldo de una reserva con la seña paga (`balance`, total menos seña; el saldo se paga al entregar: en efectivo al chofer o, si el cliente prefiere, con este enlace; no es condición para que la reserva salga a reparto). El importe y el vencimiento los calcula el back. Si ya hay un enlace vigente de esa etapa se devuelve ése (`reused: true`); si no, antes de armar otro se le pregunta a Mercado Pago por un pago del pedido cuyo aviso no haya llegado (si lo hay, se aplica y responde 409). Lo pide el cliente dueño del pedido o un admin de la distribuidora con permiso de gestionar pedidos (para mandarle el enlace al cliente); el super admin sólo lee en modo soporte, así que recibe 403. Acepta `Idempotency-Key` (UUID v4): repetir con la misma clave devuelve la misma respuesta. Lo ajeno responde 404.',
  })
  @ApiParam({ name: 'id', description: 'Order UUID' })
  @ApiCreatedResponse({ type: OrderPaymentCheckoutResponseDto })
  @ApiBadRequestResponse({
    description:
      'El id no es un UUID, o la `Idempotency-Key` no es un UUID v4 (`IDEMPOTENCY_KEY_INVALID`)',
  })
  @ApiNotFoundResponse({
    description: 'Pedido inexistente, de otro cliente o de otra distribuidora',
  })
  @ApiConflictResponse({
    description:
      'No se puede cobrar: el pedido no es de Mercado Pago (`PAYMENT_NOT_MERCADOPAGO`), ya está pagado o el pago se acababa de acreditar (`ORDER_ALREADY_PAID`), está cancelado o no tiene nada por cobrar online (`ORDER_NOT_PAYABLE`), retenido por fraude (`ORDER_PAYMENT_HELD`), venció el plazo para pagar el pedido o la seña (`PAYMENT_DEADLINE_PASSED`; el saldo no vence con el día agendado), hay un pago en curso (`PAYMENT_IN_PROGRESS`) o Mercado Pago tiene un pago que no se pudo aplicar (`PAYMENT_NEEDS_REVIEW`). También un pedido con la misma `Idempotency-Key` todavía en curso (`IDEMPOTENCY_IN_PROGRESS`).',
  })
  @ApiServiceUnavailableResponse({
    description:
      'Mercado Pago no responde (`MERCADOPAGO_UNAVAILABLE`): probar de nuevo más tarde',
  })
  async generar(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @CurrentDistributor({ required: 'staff' }) distributorId: string | null,
  ): Promise<OrderPaymentCheckoutResponseDto> {
    const esCliente = user.role === RoleType.CUSTOMER;
    await this.orders.assertLegible(
      id,
      distributorId,
      esCliente ? user.user_id : undefined,
    );
    return this.checkouts.generar(id);
  }
}
