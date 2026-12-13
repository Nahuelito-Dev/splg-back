import {
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Decimal from 'decimal.js';
import { DataSource } from 'typeorm';

import { CODIGOS_DE_ERROR, conCodigo } from '../../common/errors/con-codigo';
import { errorMessage } from '../../common/errors/error-message';
import { PaymentsService } from '../../payments/application/payments.service';
import { PaymentCheckoutItem } from '../../payments/domain/ports/payment-gateway.port';
import { Order, PaymentMethod, PaymentStatus } from '../entities/order.entity';
import { datosDelComprador } from '../domain/checkout-comprador';
import { renglonesDelCheckout } from '../domain/checkout-items';
import {
  CobroPendiente,
  cobroPendiente,
  TipoDeCobro,
  vencimientoDelCobro,
} from '../domain/cobro-pendiente';
import { totalDeBase } from '../domain/deposit-cap';
import { OrderRepositoryPort } from '../domain/ports/order.repository.port';
import { ConciliacionMercadoPagoService } from './conciliacion-mercadopago.service';

/** Lo que devuelve el checkout de un pedido (el enlace para pagar y qué cobra). */
export interface CheckoutDelPedido {
  orderId: string;
  chargeKind: TipoDeCobro;
  /** Importe del checkout, con 2 decimales. */
  amount: string;
  paymentUrl: string;
  /** Hasta cuándo se puede pagar con el enlace. */
  expiresAt: Date;
  /** true: ya había un enlace vigente de esa etapa y se devolvió ése (no se armó otro). */
  reused: boolean;
}

/** Margen mínimo de un enlace nuevo: Mercado Pago rechaza un vencimiento que ya pasó. */
const MARGEN_MINIMO_MS = 60 * 1000;

/** Texto de la sección del checkout para cada cobro que no es el pedido completo. */
const TITULO: Record<Exclude<TipoDeCobro, 'order'>, string> = {
  deposit: 'Seña de reserva',
  balance: 'Saldo de la reserva',
};

/**
 * El checkout de Mercado Pago de un pedido fuera del alta (C3): volver a generar el
 * enlace si el del alta falló o venció (pedido, seña o saldo), y el checkout del SALDO
 * de una reserva con la seña paga, que el cliente puede pagar al entregar en vez de
 * hacerlo en efectivo al chofer (la reserva sale a reparto igual). El importe y el vencimiento los calcula el back; un enlace vigente de la
 * misma etapa se devuelve en vez de armar otro (idempotente), y nunca se arma uno si
 * hay un pago de esa etapa en curso o la pasarela ya lo tiene cobrado.
 */
@Injectable()
export class CheckoutDelPedidoService {
  private readonly logger = new Logger(CheckoutDelPedidoService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly orders: OrderRepositoryPort,
    private readonly payments: PaymentsService,
    private readonly conciliacion: ConciliacionMercadoPagoService,
    private readonly config: ConfigService,
  ) {}

  /**
   * El enlace para pagar lo que falta del pedido. Quien llama ya comprobó que el
   * pedido es legible por quien pide (cliente dueño o personal de la distribuidora).
   * 404 si no existe; 409 si no hay nada que cobrar online, está retenido, venció el
   * plazo, hay un pago en curso o la pasarela ya lo cobró; 503 si Mercado Pago no
   * responde.
   */
  async generar(orderId: string): Promise<CheckoutDelPedido> {
    const pedido = await this.orders.findByIdFull(orderId);
    if (!pedido) throw new NotFoundException('Pedido no encontrado');
    const cobro = this.cobroOConflicto(pedido);
    const vence = this.vencimiento(cobro.tipo, pedido);

    const reusado = await this.enlaceVigente(pedido, cobro);
    if (reusado) return reusado;

    // A la pasarela antes de armar otro enlace: un pago aprobado cuyo aviso no llegó se
    // aplica (y no se cobra dos veces); uno en curso hace esperar.
    const veredicto = await this.conciliacion.resolverCobro(pedido, {
      saldo: cobro.tipo === 'balance',
    });
    if (veredicto === 'sin_respuesta') throw mercadoPagoNoResponde();
    if (veredicto === 'aplicado') {
      throw conCodigo(
        ConflictException,
        409,
        'El pago ya se había acreditado en Mercado Pago y se aplicó al pedido: no hace falta otro enlace',
        CODIGOS_DE_ERROR.ORDER_ALREADY_PAID,
      );
    }
    if (veredicto === 'esperar') throw pagoEnCurso();
    if (veredicto === 'revisar') {
      throw conCodigo(
        ConflictException,
        409,
        'Mercado Pago tiene un pago de este pedido que no se pudo aplicar: lo tiene que revisar el administrador antes de cobrar de nuevo',
        CODIGOS_DE_ERROR.PAYMENT_NEEDS_REVIEW,
      );
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      // Dos pedidos de enlace a la vez se ordenan acá: el segundo ve el enlace del
      // primero y lo reusa. FOR NO KEY UPDATE: el alta del intento de cobro (FK al
      // pedido, en otra conexión) no queda esperando este lock.
      const bloqueado = await queryRunner.manager
        .createQueryBuilder(Order, 'order')
        .setLock('for_no_key_update')
        .where('order.orderId = :id', { id: orderId })
        .getOne();
      if (!bloqueado) throw new NotFoundException('Pedido no encontrado');
      const ahora = this.cobroOConflicto(bloqueado);
      if (ahora.tipo !== cobro.tipo || !ahora.monto.eq(cobro.monto)) {
        throw pagoEnCurso();
      }
      const otro = await this.enlaceVigente(pedido, cobro);
      if (otro) {
        await queryRunner.commitTransaction();
        return otro;
      }

      let checkout: { initPoint: string };
      try {
        checkout = await this.payments.createCheckout({
          orderId,
          distributorId: pedido.distributorId ?? null,
          amount: cobro.monto.toNumber(),
          isDeposit: cobro.tipo === 'deposit',
          isBalance: cobro.tipo === 'balance',
          expiresAt: vence,
          items: this.renglones(pedido, cobro),
          ...datosDelComprador(
            {
              email: pedido.customer?.email ?? null,
              fullName: pedido.customer?.fullName ?? null,
              phoneNumber: pedido.customer?.phoneNumber ?? null,
            },
            pedido.address,
          ),
        });
      } catch (error) {
        if (error instanceof HttpException) throw error;
        this.logger.error(
          `No se pudo armar el checkout (${cobro.tipo}) del pedido ${orderId}: ${errorMessage(error)}`,
        );
        throw mercadoPagoNoResponde();
      }
      await queryRunner.commitTransaction();

      if (cobro.tipo === 'balance') {
        // La seña ya está cobrada: su enlace deja de cobrar mientras se paga el saldo.
        void this.payments.cerrarCheckoutsDelPedido(orderId, true);
      }
      this.logger.log(
        `Pedido ${orderId}: checkout nuevo (${cobro.tipo}) por ${cobro.monto.toFixed(2)}, vence ${vence.toISOString()}`,
      );
      return {
        orderId,
        chargeKind: cobro.tipo,
        amount: cobro.monto.toFixed(2),
        paymentUrl: checkout.initPoint,
        expiresAt: vence,
        reused: false,
      };
    } catch (error) {
      if (queryRunner.isTransactionActive) {
        await queryRunner.rollbackTransaction();
      }
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  /** El cobro pendiente, o el 409 que explica por qué no hay nada que cobrar. */
  private cobroOConflicto(pedido: Order): CobroPendiente {
    if (pedido.paymentMethod !== PaymentMethod.MERCADOPAGO) {
      throw conCodigo(
        ConflictException,
        409,
        'El pedido no se paga con Mercado Pago: no tiene enlace de pago',
        CODIGOS_DE_ERROR.PAYMENT_NOT_MERCADOPAGO,
      );
    }
    if (pedido.paymentStatus === PaymentStatus.PAID) {
      throw conCodigo(
        ConflictException,
        409,
        'El pedido ya está pagado',
        CODIGOS_DE_ERROR.ORDER_ALREADY_PAID,
      );
    }
    if (pedido.paymentFraudHold) {
      throw conCodigo(
        ConflictException,
        409,
        'El pedido está retenido por una alerta de fraude de Mercado Pago: no se puede cobrar hasta que un administrador lo revise',
        CODIGOS_DE_ERROR.ORDER_PAYMENT_HELD,
      );
    }
    const cobro = cobroPendiente(pedido);
    if (!cobro) {
      throw conCodigo(
        ConflictException,
        409,
        'El pedido no tiene nada que cobrar con Mercado Pago: ya se cobró, se canceló o está en reparto',
        CODIGOS_DE_ERROR.ORDER_NOT_PAYABLE,
      );
    }
    return cobro;
  }

  /** Hasta cuándo se paga; 409 si el plazo ya pasó (el vencimiento lo va a cancelar). */
  private vencimiento(tipo: TipoDeCobro, pedido: Order): Date {
    const vence = vencimientoDelCobro(tipo, pedido, {
      minutosDelPedido: this.config.getOrThrow<number>(
        'ORDER_MERCADOPAGO_PENDING_TTL_MINUTES',
      ),
      horasDeLaSena: this.config.getOrThrow<number>(
        'RESERVATION_DEPOSIT_TTL_HOURS',
      ),
    });
    if (vence.getTime() - Date.now() < MARGEN_MINIMO_MS) {
      throw conCodigo(
        ConflictException,
        409,
        tipo === 'order'
          ? 'Venció el plazo para pagar el pedido: se va a cancelar y liberar el stock. Hacé un pedido nuevo'
          : 'Venció el plazo para pagar la seña de la reserva: se va a cancelar y liberar el stock. Hacé una reserva nueva',
        CODIGOS_DE_ERROR.PAYMENT_DEADLINE_PASSED,
      );
    }
    return vence;
  }

  /** El enlace vigente de la etapa, si hay; 409 si hay un pago de la etapa en curso. */
  private async enlaceVigente(
    pedido: Order,
    cobro: CobroPendiente,
  ): Promise<CheckoutDelPedido | null> {
    const etapa = await this.payments.checkoutDeLaEtapa(
      pedido.orderId,
      cobro.tipo,
    );
    if (!etapa) return null;
    if (etapa.estado === 'en_curso') throw pagoEnCurso();
    return {
      orderId: pedido.orderId,
      chargeKind: cobro.tipo,
      amount: new Decimal(etapa.pago.amount).toFixed(2),
      paymentUrl: etapa.pago.paymentUrl as string,
      expiresAt: etapa.vence,
      reused: true,
    };
  }

  /**
   * Los renglones del checkout. El pedido completo vuelve a armarse con sus renglones
   * y recargos guardados (los mismos del alta); si por redondeo no suman el total, va
   * un solo renglón por el total: la pasarela tiene que cobrar EXACTAMENTE lo que el
   * registro de cobros espera.
   */
  private renglones(
    pedido: Order,
    cobro: CobroPendiente,
  ): PaymentCheckoutItem[] {
    const corto = pedido.orderId.slice(0, 8);
    const unico = (titulo: string): PaymentCheckoutItem[] => [
      {
        id: `${cobro.tipo}-${pedido.orderId}`,
        title: titulo,
        quantity: 1,
        unitPrice: cobro.monto.toNumber(),
      },
    ];
    if (cobro.tipo !== 'order') return unico(TITULO[cobro.tipo]);

    const renglones = renglonesDelCheckout(
      (pedido.items ?? []).map((item) => ({
        id: item.gasCylinderId,
        title: item.gasCylinder?.type ?? 'Garrafa',
        quantity: item.quantity,
        unitPrice: Number(item.unitPrice),
      })),
      {
        zona: pedido.zoneSurchargeAmount ?? 0,
        envases: pedido.containerChargeAmount ?? 0,
        online: pedido.paymentSurchargeAmount ?? 0,
        express: pedido.expressDegradedAt
          ? 0
          : (pedido.expressSurchargeAmount ?? 0),
      },
    );
    const suma = renglones.reduce(
      (acc, r) => acc.plus(new Decimal(r.unitPrice).times(r.quantity)),
      new Decimal(0),
    );
    return totalDeBase(suma).eq(cobro.monto)
      ? renglones
      : unico(`Pedido #${corto}`);
  }
}

function pagoEnCurso(): ConflictException {
  return conCodigo(
    ConflictException,
    409,
    'Hay un pago de este pedido en curso en Mercado Pago: esperá a que se resuelva antes de pedir otro enlace',
    CODIGOS_DE_ERROR.PAYMENT_IN_PROGRESS,
  );
}

function mercadoPagoNoResponde(): ServiceUnavailableException {
  return conCodigo(
    ServiceUnavailableException,
    503,
    'Mercado Pago no responde en este momento: probá de nuevo en unos minutos',
    CODIGOS_DE_ERROR.MERCADOPAGO_UNAVAILABLE,
  );
}
