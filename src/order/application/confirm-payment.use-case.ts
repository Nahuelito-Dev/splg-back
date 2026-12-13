import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DataSource } from 'typeorm';

import { Order, OrderStatus, PaymentStatus } from '../entities/order.entity';
import {
  DestinoDelPagoAprobado,
  destinoDelPagoAprobado,
  PagoAprobado,
} from '../domain/pago-aprobado';
import { senaCubreElTotal } from '../domain/cobro-pendiente';
import { esperaPagoOnline } from '../domain/espera-pago-online';
import { marcarOfrecible } from '../domain/vencimiento-sin-chofer';
import { OrderRepositoryPort } from '../domain/ports/order.repository.port';
import { DispatchOfferRepositoryPort } from '../domain/ports/dispatch-offer.repository.port';
import { DispatchOfferStatus } from '../entities/dispatch-offer.entity';
import { PaymentsService } from '../../payments/application/payments.service';
import { OrigenDelEstadoDelPago } from '../../payments/domain/payment.enums';
import { RefundsService } from '../../payments/application/refunds.service';
import { RealtimeDispatchPort } from '../domain/ports/realtime-dispatch.port';
import { NotificationPort } from '../domain/ports/notification.port';
import { DispatchOrchestratorService } from './dispatch-orchestrator.service';
import { errorMessage } from '../../common/errors/error-message';
import {
  idCortoDePedido,
  pedirAvisoAlAdmin,
} from '../../common/events/aviso-al-admin';

/** Payload que llega del webhook de MercadoPago (query params `type`/`data.id`). */
export interface ConfirmPaymentInput {
  type?: string;
  dataId?: string;
  xSignature?: string;
  xRequestId?: string;
  /** De dónde viene esta lectura del pago (por defecto, un webhook). */
  origin?: OrigenDelEstadoDelPago;
  /** Cuenta propia de Mercado Pago de la notificación (id de la credencial). */
  credentialId?: string;
}

/**
 * Caso de uso: confirmar el pago de un pedido MERCADOPAGO a partir de la
 * notificación webhook.
 *
 * Idempotente por diseño: MercadoPago reintenta notificaciones ante cualquier
 * respuesta que no sea 2xx (y a veces igual reintenta con 2xx), así que este
 * use-case puede ejecutarse varias veces para el MISMO pago sin efectos
 * duplicados — nunca se despacha dos veces un pedido ya pagado.
 *
 * NO valida la firma acá (la valida el controller antes de llamar a
 * `execute`, para loguear el intento inválido sin filtrar detalles del
 * dominio) — este use-case asume que ya se validó.
 *
 * Tampoco habla con la pasarela ni con el ledger de pagos directamente: eso
 * es responsabilidad de `PaymentsService` (módulo `payments`). Este use-case
 * consume su resultado NORMALIZADO y aplica los efectos de NEGOCIO del
 * pedido (marcar PAID/seña, despachar) — la separación evita que `order`
 * conozca MercadoPago.
 */
@Injectable()
export class ConfirmPaymentUseCase {
  private readonly logger = new Logger(ConfirmPaymentUseCase.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly orders: OrderRepositoryPort,
    private readonly paymentsService: PaymentsService,
    private readonly dispatchOrchestrator: DispatchOrchestratorService,
    private readonly dispatch: RealtimeDispatchPort,
    private readonly notificationService: NotificationPort,
    private readonly refunds: RefundsService,
    private readonly events: EventEmitter2,
    private readonly offers: DispatchOfferRepositoryPort,
  ) {}

  async execute(input: ConfirmPaymentInput): Promise<void> {
    const payment = await this.paymentsService.confirmFromGateway({
      type: input.type,
      dataId: input.dataId,
      origin: input.origin,
      credentialId: input.credentialId,
    });

    if (!payment) {
      // PaymentsService ya logueó el motivo (tipo irrelevante, sin dataId,
      // consulta a la pasarela fallida, o pago sin external_reference).
      return;
    }

    const order = await this.orders.findByIdFull(payment.externalReference);
    if (!order) {
      this.logger.warn(
        `Pago ${payment.gatewayPaymentId} referencia un pedido inexistente: ${payment.externalReference}`,
      );
      return;
    }

    if (payment.contracargoAConciliar && order.distributorId) {
      // La doc de Mercado Pago no dice a quién se reintegra un contracargo `reimbursed`
      // sin la resolución del caso (`coverage_applied`): no se asienta solo.
      pedirAvisoAlAdmin(this.events, this.logger, {
        distributorId: order.distributorId,
        kind: 'payment_chargeback_review',
        title: 'Contracargo reintegrado: conciliarlo a mano',
        body: `Pedido #${idCortoDePedido(order.orderId)}: Mercado Pago informa que el dinero del contracargo del pago ${payment.gatewayPaymentId} fue reintegrado, pero no confirma que el caso se haya resuelto a favor del comercio. Revisalo en Mercado Pago y, si el dinero volvió a tu cuenta, registrá el ingreso en la caja.`,
        link: { entity: 'order', id: order.orderId },
        dedupeKey: `mp-contracargo-conciliar:${payment.gatewayPaymentId}`,
      });
    }

    if (payment.contracargoReintegrado && order.distributorId) {
      pedirAvisoAlAdmin(this.events, this.logger, {
        distributorId: order.distributorId,
        kind: 'payment_chargeback_resolved',
        title: 'Contracargo resuelto a favor del comercio',
        body: `Pedido #${idCortoDePedido(order.orderId)}: Mercado Pago te devolvió el dinero del contracargo del pago ${payment.gatewayPaymentId}. Se asentó el ingreso en la caja.`,
        link: { entity: 'order', id: order.orderId },
        dedupeKey: `mp-contracargo-resuelto:${payment.gatewayPaymentId}`,
      });
    }

    if (payment.devolucionExterna) {
      this.avisarDevolucionExterna(
        order,
        payment.gatewayPaymentId,
        payment.devolucionExterna,
      );
    }

    if (payment.alertaDeFraude) {
      await this.frenarPorFraude(order, payment.gatewayPaymentId);
      return;
    }

    // Un pago con reclamo abierto ya se había acreditado: si el aviso de la
    // aprobación no llegó, el pedido se da por cobrado igual (el reclamo se avisa
    // aparte, al registrar el estado).
    if (payment.status === 'approved' || payment.status === 'in_mediation') {
      if (payment.montoDistinto) {
        // La pasarela aprobó un importe distinto del esperado (el ledger ya
        // quedó marcado): el pedido no se da por pagado ni se despacha hasta
        // que alguien lo revise.
        this.logger.error(
          `Pago ${payment.gatewayPaymentId} del pedido ${order.orderId} aprobado por ${payment.montoDistinto.cobrado} (esperado ${payment.montoDistinto.esperado}): pedido sin despachar, requiere revisión`,
        );
        // Sea cual sea el estado del pedido (también cancelado o ya pagado): hay plata
        // cobrada por un importe raro que nadie va a devolver sola.
        if (order.distributorId) {
          pedirAvisoAlAdmin(this.events, this.logger, {
            distributorId: order.distributorId,
            kind: 'payment_needs_review',
            title: 'Pago de Mercado Pago por un importe distinto',
            body: `Pedido #${idCortoDePedido(order.orderId)}: Mercado Pago cobró el pago ${payment.gatewayPaymentId} por ${payment.montoDistinto.cobrado} y se esperaba ${payment.montoDistinto.esperado}. No se despacha ni se devuelve solo: revisalo en Mercado Pago.`,
            link: { entity: 'order', id: order.orderId },
            dedupeKey: `mp-revisar:${order.orderId}:${payment.gatewayPaymentId}`,
          });
        }
        return;
      }
      await this.handleApproved(order, {
        id: payment.gatewayPaymentId,
        isDeposit: payment.isDeposit,
        isBalance: payment.isBalance,
      });
      return;
    }

    if (payment.status === 'rejected' || payment.status === 'cancelled') {
      await this.handleRejected(order, payment.gatewayPaymentId, payment);
      return;
    }

    // pending, in_process, authorized (el pago sigue en curso: el pedido espera y la
    // conciliación no lo cancela por vencimiento), refunded y charged_back (el ledger y
    // la caja ya quedaron al día y el administrador ya fue avisado).
    this.logger.debug(
      `Pago ${payment.gatewayPaymentId} del pedido ${order.orderId} en estado ${payment.status}: sin cambios en el pedido`,
    );
  }

  /**
   * Alerta de fraude de Mercado Pago sobre un pago ya hecho: la documentación manda
   * no entregar el pedido. Se avisa al administrador (decide si cancela y devuelve) y,
   * si el pedido todavía no lo tomó un chofer, vuelve a «esperando pago»: así deja de
   * ofrecerse, de aparecer entre los disponibles y nadie lo acepta ni lo asigna.
   * Si ya está en camino, sólo el aviso: no se le quita al chofer.
   *
   * Doc: https://www.mercadopago.com.ar/developers/es/docs/your-integrations/notifications/additional-info
   */
  private async frenarPorFraude(
    order: Order,
    gatewayPaymentId: string,
  ): Promise<void> {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    let frenado = false;
    let estado: OrderStatus = order.status;
    try {
      const locked = await queryRunner.manager
        .createQueryBuilder(Order, 'order')
        .setLock('pessimistic_write')
        .where('order.orderId = :id', { id: order.orderId })
        .getOne();
      if (locked) {
        estado = locked.status;
        // PENDING o RESERVED (con seña paga), sin chofer: se retiene. Uno que ya
        // tiene chofer o está cerrado sólo avisa.
        if (
          (locked.status === OrderStatus.PENDING ||
            locked.status === OrderStatus.RESERVED) &&
          !locked.deliveryId &&
          !locked.paymentFraudHold
        ) {
          locked.paymentFraudHold = true;
          await queryRunner.manager.save(locked);
          // Las ofertas vivas a choferes se retiran en la misma transacción (una parada de
          // un lote de recorrido se retira sola: el lote la saltea mientras esté retenida).
          await this.offers.withdrawOtherActiveOffers(
            queryRunner.manager,
            locked.orderId,
            null,
            DispatchOfferStatus.SUPERSEDED,
          );
          frenado = true;
        }
      }
      await queryRunner.commitTransaction();
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }

    this.logger.error(
      `ALERTA DE FRAUDE de Mercado Pago sobre el pago ${gatewayPaymentId} del pedido ${order.orderId} (${estado}): ${frenado ? 'se frenó el despacho' : 'el pedido ya no se puede frenar'}`,
    );
    if (!order.distributorId) return;
    pedirAvisoAlAdmin(this.events, this.logger, {
      distributorId: order.distributorId,
      kind: 'payment_fraud_alert',
      title: 'Alerta de fraude de Mercado Pago',
      body: `Pedido #${idCortoDePedido(order.orderId)}: Mercado Pago detectó un posible fraude en el pago ${gatewayPaymentId} y pide no entregar el pedido. ${
        frenado
          ? 'Se frenó el despacho: cancelá el pedido para devolver el pago, o revisalo en Mercado Pago.'
          : 'El pedido ya estaba en manos de un chofer o cerrado: revisalo urgente.'
      }`,
      link: { entity: 'order', id: order.orderId },
      dedupeKey: `mp-fraude:${gatewayPaymentId}`,
      email: true,
    });
  }

  /**
   * Un intento de pago rechazado o cancelado en Mercado Pago: el pedido queda
   * con el pago FALLIDO (el cliente y el administrador lo ven) y sigue
   * pendiente, con el stock reservado y sin `gatewayPaymentId`. No se cancela
   * acá: lo cancela y libera el stock el vencimiento por falta de pago
   * (`ReservationService.expireUnpaidMercadoPagoOrders`), el mismo camino de
   * un pedido abandonado. Si el cliente reintenta y se aprueba, `handleApproved`
   * lo pasa a pagado.
   *
   * Sólo toca un pedido normal, pendiente y con el pago en pendiente: el
   * rechazo de la seña de una reserva deja la reserva como está (vence por su
   * plazo), y una notificación atrasada no pisa un pedido pagado o cerrado.
   */
  private async handleRejected(
    order: Order,
    paymentId: string,
    payment: { status: string; isDeposit: boolean; isBalance: boolean },
  ): Promise<void> {
    if (payment.isDeposit || payment.isBalance) {
      // La seña o el saldo de una reserva: la reserva queda como está (vence por su
      // plazo) y el cliente se entera en vivo para reintentar con el mismo enlace.
      const tipo = payment.isDeposit ? 'deposit' : 'balance';
      const sigueEsperando = payment.isDeposit
        ? order.status === OrderStatus.RESERVED && !order.depositPaid
        : order.depositPaid &&
          order.paymentStatus !== PaymentStatus.PAID &&
          (order.status === OrderStatus.RESERVED ||
            order.status === OrderStatus.PENDING);
      this.logger.log(
        `${tipo === 'deposit' ? 'Seña' : 'Saldo'} de la reserva ${order.orderId}: pago ${paymentId} ${payment.status}${sigueEsperando ? '; la reserva sigue esperando el pago' : '; la reserva ya no lo espera, sin aviso'}`,
      );
      if (sigueEsperando) {
        this.avisarPagoRechazado(
          order,
          payment.status,
          tipo,
          order.paymentStatus,
        );
      }
      return;
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    let marcado = false;
    try {
      const locked = await queryRunner.manager
        .createQueryBuilder(Order, 'order')
        .setLock('pessimistic_write')
        .where('order.orderId = :id', { id: order.orderId })
        .getOne();
      if (
        locked &&
        locked.status === OrderStatus.PENDING &&
        !locked.gatewayPaymentId &&
        locked.paymentStatus === PaymentStatus.PENDING
      ) {
        locked.paymentStatus = PaymentStatus.FAILED;
        await queryRunner.manager.save(locked);
        marcado = true;
      }
      await queryRunner.commitTransaction();
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }

    this.logger.log(
      marcado
        ? `Pago ${paymentId} del pedido ${order.orderId} ${payment.status}: pedido con el pago fallido, sigue pendiente hasta que se reintente o venza`
        : `Pago ${paymentId} del pedido ${order.orderId} ${payment.status}: el pedido ya no está pendiente de pago, sin cambios`,
    );
    if (!marcado) return;
    this.avisarPagoRechazado(
      order,
      payment.status,
      'payment',
      PaymentStatus.FAILED,
    );
  }

  /** `order:payment-rejected` al cliente (pedido, seña o saldo). Nunca lanza. */
  private avisarPagoRechazado(
    order: Order,
    gatewayStatus: string,
    tipo: 'payment' | 'deposit' | 'balance',
    paymentStatus: PaymentStatus,
  ): void {
    try {
      this.dispatch.notifyCustomer(order.customerId, 'order:payment-rejected', {
        orderId: order.orderId,
        tipo,
        paymentStatus,
        gatewayStatus,
        updatedAt: new Date(),
      });
    } catch (error) {
      this.logger.warn(
        `No se pudo emitir order:payment-rejected del pedido ${order.orderId}: ${errorMessage(error)}`,
      );
    }
  }

  /**
   * Mercado Pago devolvió el pago por su cuenta (devolución desde su panel o
   * contracargo). El ledger y la caja ya quedaron al día en `PaymentsService`;
   * acá sólo se avisa al administrador, que decide qué hacer con el pedido (no
   * se cancela ni se reintegra de nuevo). Una vez por pago de la pasarela y tipo
   * (el aviso no se repite aunque MP reenvíe la notificación). No sale si el
   * sistema tiene una solicitud de reintegro propia de ese pago: eso se decide
   * en `PaymentsService`, que es quien llena `devolucionExterna`.
   */
  private avisarDevolucionExterna(
    order: Order,
    gatewayPaymentId: string,
    devolucion: { contracargo: boolean },
  ): void {
    if (!order.distributorId) return;
    const corto = idCortoDePedido(order.orderId);
    pedirAvisoAlAdmin(this.events, this.logger, {
      distributorId: order.distributorId,
      kind: devolucion.contracargo ? 'payment_chargeback' : 'payment_refunded',
      title: devolucion.contracargo
        ? 'Contracargo de un pago'
        : 'Pago devuelto desde Mercado Pago',
      body: devolucion.contracargo
        ? `Pedido #${corto}: el cliente desconoció el pago (contracargo). Mientras se resuelve, Mercado Pago retiene el dinero. Revisá el pedido y presentá la documentación.`
        : `Pedido #${corto}: el pago se devolvió desde el panel de Mercado Pago. Revisá el pedido.`,
      link: { entity: 'order', id: order.orderId },
      dedupeKey: `mp-${devolucion.contracargo ? 'chargeback' : 'refunded'}:${gatewayPaymentId}`,
    });
  }

  /**
   * Aplica un pago aprobado al pedido, dentro de una transacción con lock pesimista
   * (dos avisos concurrentes del MISMO pago no pasan ambos el chequeo) y decide con
   * `destinoDelPagoAprobado`: seña, saldo de la reserva, pedido completo, reintento o
   * cobro de más. Lo que habla con terceros (despacho, devolución a la pasarela,
   * avisos) va después del commit y sin esperarlo: el webhook contesta rápido.
   * Lo único que se espera es dejar REGISTRADA una devolución: si no se puede, lanza
   * (503) y la pasarela reintenta el aviso.
   */
  private async handleApproved(
    order: Order,
    pago: PagoAprobado,
  ): Promise<void> {
    const paymentId = pago.id;
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    let destino: DestinoDelPagoAprobado = 'ignorado';
    let despachar = false;
    let senaCubreTodo = false;
    try {
      const locked = await queryRunner.manager
        .createQueryBuilder(Order, 'order')
        .setLock('pessimistic_write')
        .where('order.orderId = :id', { id: order.orderId })
        .getOne();

      if (!locked) {
        await queryRunner.commitTransaction();
        this.logger.warn(
          `Pedido ${order.orderId} desapareció antes de confirmar el pago`,
        );
        return;
      }

      destino = destinoDelPagoAprobado(locked, pago);
      const esperabaElPago = esperaPagoOnline(locked);
      const marcarPagado = () => {
        locked.paymentStatus = PaymentStatus.PAID;
        // Lo que el remito y el recibo muestran como «Cobrado el».
        locked.paymentConfirmedAt = new Date();
        // Recién ahora sale al despacho: desde acá corre la espera de chofer.
        if (
          esperabaElPago &&
          !esperaPagoOnline(locked) &&
          locked.status === OrderStatus.PENDING &&
          !locked.deliveryId
        ) {
          marcarOfrecible(locked, locked.paymentConfirmedAt);
        }
      };

      if (destino === 'sena') {
        // La seña: queda `depositPaid` y su id de pago. Si la seña cubre el total no hay
        // saldo y el pedido queda pagado; si no, el pedido sigue pendiente de pago y el
        // saldo se paga al entregar (efectivo al chofer o enlace de Mercado Pago). La
        // reserva no sale ahora: la activa el cron el día agendado.
        locked.depositPaid = true;
        locked.gatewayPaymentId = paymentId;
        senaCubreTodo = senaCubreElTotal(locked);
        if (senaCubreTodo) marcarPagado();
        await queryRunner.manager.save(locked);
      } else if (destino === 'saldo') {
        // Pagado por Mercado Pago: el chofer ya no cobra efectivo. No se despacha: la
        // reserva ya salió (o la activa el cron) con la seña paga.
        locked.balanceGatewayPaymentId = paymentId;
        marcarPagado();
        await queryRunner.manager.save(locked);
      } else if (destino === 'pedido') {
        locked.gatewayPaymentId = paymentId;
        marcarPagado();
        // El pago del pedido completo lo despacha como siempre (el orquestador
        // decide si hay a quién ofrecérselo).
        despachar = true;
        await queryRunner.manager.save(locked);
      }
      await queryRunner.commitTransaction();
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }

    switch (destino) {
      case 'sobre_cancelado':
        // El pago llegó después de la cancelación: la plata quedó cobrada de un pedido
        // que ya no existe, se devuelve (CU-168). La solicitud queda registrada acá (si
        // no se puede, lanza: 503 y reintento) y la pasarela se llama en segundo plano.
        this.logger.warn(
          `Pago ${paymentId} de un pedido cancelado (${order.orderId}): se devuelve`,
        );
        await this.refunds.pedirReintegroPorCancelacion(order.orderId);
        return;
      case 'duplicado':
        await this.devolverCobroDuplicado(order, paymentId);
        return;
      case 'reintento':
      case 'ignorado':
        this.logger.debug(
          `Pedido ${order.orderId}: pago ${paymentId} ${destino === 'reintento' ? 'ya aplicado (reintento del aviso)' : `sobre un pedido ${order.status}, sin efectos`}`,
        );
        return;
      case 'sena':
        this.logger.log(
          `Seña de la reserva ${order.orderId} pagada (MercadoPago ${paymentId})${senaCubreTodo ? ': cubre el total, el pedido queda pagado' : ''}`,
        );
        break;
      case 'saldo':
        this.logger.log(
          `Saldo de la reserva ${order.orderId} pagado (MercadoPago ${paymentId})`,
        );
        break;
      case 'pedido':
        this.logger.log(
          `Pedido ${order.orderId} confirmado como PAGADO (MercadoPago ${paymentId}) → despachando`,
        );
        break;
    }

    if (despachar) {
      // Sin esperarlo: el webhook no espera al despacho (que habla con los choferes).
      // `order` (con relaciones completas de findByIdFull) arma el payload.
      order.paymentStatus = PaymentStatus.PAID;
      if (destino === 'pedido') order.gatewayPaymentId = paymentId;
      void this.dispatchOrchestrator
        .offerToNextDriver(order)
        .catch((error: unknown) =>
          this.logger.error(
            `Falló el despacho post-pago del pedido ${order.orderId}: ${errorMessage(error)}`,
          ),
        );
    }

    this.notificarPagoAprobado(
      order.customerId,
      order.orderId,
      destino === 'sena'
        ? senaCubreTodo
          ? 'payment'
          : 'deposit'
        : destino === 'saldo'
          ? 'balance'
          : 'payment',
      order.distributorId,
    );
  }

  /**
   * Un segundo pago aprobado de un pedido que ya estaba cobrado: se devuelve ese pago
   * (nunca el primero) por el circuito de reintegros (CU-168) y se avisa en la
   * bandeja. La solicitud se registra acá (si no se puede, lanza: 503 y reintento) y
   * la pasarela se llama en segundo plano: si la rechaza, queda en los reintegros y el
   * administrador recibe el aviso del reintegro fallido.
   */
  private async devolverCobroDuplicado(
    order: Order,
    gatewayPaymentId: string,
  ): Promise<void> {
    this.logger.warn(
      `Pedido ${order.orderId}: el pago ${gatewayPaymentId} es un segundo cobro de un pedido ya pagado; se devuelve`,
    );
    await this.refunds.pedirReintegroDePagoDuplicado(gatewayPaymentId);
    if (!order.distributorId) return;
    pedirAvisoAlAdmin(this.events, this.logger, {
      distributorId: order.distributorId,
      kind: 'payment_duplicate',
      title: 'Pago duplicado de Mercado Pago',
      body: `Pedido #${idCortoDePedido(order.orderId)}: el cliente pagó dos veces. Se pidió la devolución del pago ${gatewayPaymentId} (el segundo); si Mercado Pago la rechaza, queda en los reintegros para reintentarla.`,
      link: { entity: 'order', id: order.orderId },
      dedupeKey: `mp-duplicado:${gatewayPaymentId}`,
    });
  }

  /**
   * Avisa al cliente que su pago se aprobó (el del pedido, la seña o el saldo de la
   * reserva), en tiempo real y por push. Sólo en la primera confirmación (no en los
   * reintentos del webhook), NO se espera y nunca lanza. En una seña el pedido sigue
   * con el pago pendiente (queda `depositPaid` y falta el saldo): `tipo: 'deposit'`.
   */
  private notificarPagoAprobado(
    customerId: string,
    orderId: string,
    tipo: 'payment' | 'deposit' | 'balance',
    distributorId: string,
  ): void {
    const esSena = tipo === 'deposit';
    try {
      this.dispatch.notifyCustomer(customerId, 'order:payment-approved', {
        orderId,
        tipo,
        paymentStatus: esSena ? PaymentStatus.PENDING : PaymentStatus.PAID,
        updatedAt: new Date(),
      });
    } catch (error) {
      this.logger.warn(
        `No se pudo emitir order:payment-approved del pedido ${orderId}: ${errorMessage(error)}`,
      );
    }
    try {
      void this.notificationService
        .sendPaymentApprovedPush(customerId, orderId, esSena, distributorId)
        .catch((error: unknown) =>
          this.logger.warn(
            `No se pudo enviar el push de pago aprobado del pedido ${orderId}: ${errorMessage(error)}`,
          ),
        );
    } catch (error) {
      this.logger.warn(
        `No se pudo enviar el push de pago aprobado del pedido ${orderId}: ${errorMessage(error)}`,
      );
    }
  }
}
