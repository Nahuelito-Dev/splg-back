import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  NotFoundException,
  UnauthorizedException,
  VERSION_NEUTRAL,
  VersioningType,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import type { Server } from 'http';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { PermissionGuard } from '../admin/guards/permission.guard';
import { StaffPermissionsService } from '../admin/staff-permissions.service';
import { RoleType } from '../common/constants/role-type.enum';
import type { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { GlobalExceptionFilter } from '../common/filters/global-exception.filter';
import { AlcanceGuard } from '../common/guards/alcance.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import type { Permiso } from '../common/permisos/catalogo';
import { crearValidationPipe } from '../common/validation/validation-pipe';
import { PaymentsService } from '../payments/application/payments.service';
import { CheckoutDelPedidoService } from './application/checkout-del-pedido.service';
import { ConciliacionMercadoPagoService } from './application/conciliacion-mercadopago.service';
import { NotificationPort } from './domain/ports/notification.port';
import { OrderRepositoryPort } from './domain/ports/order.repository.port';
import { RealtimeDispatchPort } from './domain/ports/realtime-dispatch.port';
import {
  Order,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
} from './entities/order.entity';
import { OrderPaymentV3Controller } from './order-payment-v3.controller';
import { OrderService } from './order.service';

const D = '3f1c5a52-6a3e-4d6c-9a0e-2f7b6a1d9c11';
const YO = '0d6f0c34-8b7e-4c1a-9f3b-5a2e7d9c1b20';
const PEDIDO = '7d9b6f3e-1a2b-4c3d-8e4f-5a6b7c8d9e0f';

/** `AuthGuard` reducido a headers: sin token 401; el rol sale de `x-rol`. */
class AuthDePrueba implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (!req.headers.authorization) {
      throw new UnauthorizedException('Sin token o token inválido');
    }
    req.user = {
      user_id: YO,
      email: 'yo@splg.com',
      role: req.headers['x-rol'] as RoleType,
      distributor_id: D,
      support_session_id: null,
    } as AuthenticatedUser;
    req.distributorId = req.headers['x-sin-empresa'] ? null : D;
    return true;
  }
}

/**
 * Matriz HTTP de `POST /v3/orders/:id/payment/checkout` con el servicio REAL
 * (`CheckoutDelPedidoService`): sólo la base, el registro de cobros y la pasarela son
 * dobles. Ninguna prueba llama a Mercado Pago.
 */
describe('POST /v3/orders/:id/payment/checkout (matriz HTTP)', () => {
  let app: INestApplication<Server>;
  let delActor: Permiso[];
  let pedido: Partial<Order>;
  let bloqueado: Partial<Order>;

  const orders = { findByIdFull: jest.fn() };
  const payments = {
    checkoutDeLaEtapa: jest.fn(),
    createCheckout: jest.fn(),
    cerrarCheckoutsDelPedido: jest.fn().mockResolvedValue(undefined),
  };
  const conciliacion = { resolverCobro: jest.fn() };
  const orderService = { assertLegible: jest.fn() };
  const queryRunner = {
    connect: jest.fn(),
    startTransaction: jest.fn(),
    commitTransaction: jest.fn(),
    rollbackTransaction: jest.fn(),
    release: jest.fn(),
    isTransactionActive: true,
    manager: {
      createQueryBuilder: jest.fn(() => ({
        setLock: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        getOne: jest.fn(() => Promise.resolve(bloqueado)),
      })),
    },
  };

  beforeAll(async () => {
    const modulo = await Test.createTestingModule({
      controllers: [OrderPaymentV3Controller],
      providers: [
        CheckoutDelPedidoService,
        { provide: OrderService, useValue: orderService },
        {
          provide: DataSource,
          useValue: { createQueryRunner: () => queryRunner },
        },
        { provide: OrderRepositoryPort, useValue: orders },
        { provide: PaymentsService, useValue: payments },
        { provide: ConciliacionMercadoPagoService, useValue: conciliacion },
        {
          provide: ConfigService,
          useValue: {
            getOrThrow: (k: string) =>
              k === 'RESERVATION_DEPOSIT_TTL_HOURS' ? 48 : 60,
          },
        },
        {
          provide: RealtimeDispatchPort,
          useValue: { notifyCustomer: jest.fn() },
        },
        {
          provide: NotificationPort,
          useValue: {
            sendOrderNoticePush: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: StaffPermissionsService,
          useValue: {
            deUsuario: () =>
              Promise.resolve({ todos: false, rol: null, permisos: delActor }),
          },
        },
        Reflector,
        { provide: APP_GUARD, useClass: AuthDePrueba },
        { provide: APP_GUARD, useClass: RolesGuard },
        { provide: APP_GUARD, useClass: PermissionGuard },
        { provide: APP_GUARD, useClass: AlcanceGuard },
      ],
    }).compile();
    app = modulo.createNestApplication<INestApplication<Server>>({
      logger: false,
    });
    app.setGlobalPrefix('api');
    app.enableVersioning({
      type: VersioningType.URI,
      defaultVersion: [VERSION_NEUTRAL, '1'],
    });
    app.useGlobalFilters(new GlobalExceptionFilter(app.getHttpAdapter()));
    app.useGlobalPipes(crearValidationPipe());
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app.close();
  });

  const pedidoComun = (): Partial<Order> => ({
    orderId: PEDIDO,
    distributorId: D,
    customerId: 'cli-1',
    status: OrderStatus.PENDING,
    paymentMethod: PaymentMethod.MERCADOPAGO,
    paymentStatus: PaymentStatus.PENDING,
    paymentFraudHold: false,
    totalAmount: 27900,
    depositAmount: 0,
    depositPaid: false,
    gatewayPaymentId: null,
    balanceGatewayPaymentId: null,
    createdAt: new Date(),
    scheduledDate: null,
    zoneSurchargeAmount: 0,
    containerChargeAmount: 0,
    paymentSurchargeAmount: 0,
    expressSurchargeAmount: 0,
    expressDegradedAt: null,
    items: [
      {
        gasCylinderId: 'g1',
        quantity: 2,
        unitPrice: 13950,
        gasCylinder: { type: 'Garrafa 10 kg' },
      },
    ] as never,
    customer: {
      email: 'c@test.com',
      fullName: 'Cli Ente',
      phoneNumber: null,
    } as never,
    address: {
      street: 'Calle 123',
      city: 'Posadas',
      postalCode: '3300',
      floor: null,
      apartment: null,
    } as never,
  });

  const reservaConSena = (): Partial<Order> => ({
    ...pedidoComun(),
    status: OrderStatus.RESERVED,
    depositAmount: 13950,
    depositPaid: true,
    gatewayPaymentId: 'mp-sena',
    scheduledDate: '2030-01-10',
  });

  const usar = (p: Partial<Order>) => {
    pedido = p;
    bloqueado = { ...p };
    orders.findByIdFull.mockResolvedValue(pedido);
  };

  beforeEach(() => {
    jest.clearAllMocks();
    delActor = ['pedidos.gestionar', 'pedidos.ver'];
    usar(pedidoComun());
    orderService.assertLegible.mockResolvedValue(undefined);
    payments.checkoutDeLaEtapa.mockResolvedValue(null);
    payments.createCheckout.mockResolvedValue({
      initPoint: 'https://mp.test/checkout/nuevo',
      preferenceId: 'pref-2',
      credentialId: null,
    });
    payments.cerrarCheckoutsDelPedido.mockResolvedValue(undefined);
    conciliacion.resolverCobro.mockResolvedValue('libre');
  });

  const como = (rol: RoleType, extra: Record<string, string> = {}) => ({
    authorization: 'Bearer x',
    'x-rol': rol,
    ...extra,
  });
  const http = () => request(app.getHttpServer());
  const ruta = (id = PEDIDO) => `/api/v3/orders/${id}/payment/checkout`;
  const cuerpo = (res: { body: unknown }) =>
    res.body as Record<string, unknown>;

  describe('201', () => {
    it('el cliente dueño regenera el enlace del pedido completo, por el total y con los renglones del pedido', async () => {
      const res = await http()
        .post(ruta())
        .set(como(RoleType.CUSTOMER))
        .expect(201);
      expect(res.body).toMatchObject({
        orderId: PEDIDO,
        chargeKind: 'order',
        amount: '27900.00',
        paymentUrl: 'https://mp.test/checkout/nuevo',
        reused: false,
      });
      // El cliente sólo puede pedir el suyo: se le pasa su usuario a la lectura.
      expect(orderService.assertLegible).toHaveBeenCalledWith(PEDIDO, D, YO);
      expect(payments.createCheckout).toHaveBeenCalledWith(
        expect.objectContaining({
          orderId: PEDIDO,
          amount: 27900,
          isDeposit: false,
          isBalance: false,
          items: [
            {
              id: 'g1',
              title: 'Garrafa 10 kg',
              quantity: 2,
              unitPrice: 13950,
            },
          ],
        }),
      );
    });

    it('el saldo de una reserva con la seña paga: total menos seña, vence a los minutos del pago online (no con el día agendado) y cierra el enlace de la seña', async () => {
      usar(reservaConSena());
      const antes = Date.now();
      const res = await http()
        .post(ruta())
        .set(como(RoleType.ADMIN))
        .expect(201);
      expect(res.body).toMatchObject({
        chargeKind: 'balance',
        amount: '13950.00',
      });
      const vence = new Date((res.body as { expiresAt: string }).expiresAt);
      expect(vence.getTime()).toBeGreaterThanOrEqual(antes + 59 * 60_000);
      expect(vence.getTime()).toBeLessThanOrEqual(Date.now() + 61 * 60_000);
      expect(orderService.assertLegible).toHaveBeenCalledWith(
        PEDIDO,
        D,
        undefined,
      );
      expect(payments.createCheckout).toHaveBeenCalledWith(
        expect.objectContaining({
          amount: 13950,
          isDeposit: false,
          isBalance: true,
          items: [expect.objectContaining({ title: 'Saldo de la reserva' })],
        }),
      );
      // A la pasarela se le pregunta sin contar la seña.
      expect(conciliacion.resolverCobro).toHaveBeenCalledWith(pedido, {
        saldo: true,
      });
      expect(payments.cerrarCheckoutsDelPedido).toHaveBeenCalledWith(
        PEDIDO,
        true,
      );
    });

    it('el saldo de una reserva ya entregada con el pago pendiente (el chofer no cobró): 201', async () => {
      usar({ ...reservaConSena(), status: OrderStatus.DELIVERED });
      const res = await http()
        .post(ruta())
        .set(como(RoleType.CUSTOMER))
        .expect(201);
      expect(res.body).toMatchObject({
        chargeKind: 'balance',
        amount: '13950.00',
      });
      expect(payments.createCheckout).toHaveBeenCalledWith(
        expect.objectContaining({ isBalance: true, isDeposit: false }),
      );
    });

    it('la seña de una reserva sin seña paga', async () => {
      usar({
        ...reservaConSena(),
        depositPaid: false,
        gatewayPaymentId: null,
        createdAt: new Date(),
      });
      const res = await http()
        .post(ruta())
        .set(como(RoleType.CUSTOMER))
        .expect(201);
      expect(res.body).toMatchObject({
        chargeKind: 'deposit',
        amount: '13950.00',
      });
      expect(payments.createCheckout).toHaveBeenCalledWith(
        expect.objectContaining({ isDeposit: true, isBalance: false }),
      );
    });

    it('idempotente: con un enlace vigente de la etapa lo devuelve y no arma otro ni llama a la pasarela', async () => {
      const vence = new Date(Date.now() + 30 * 60 * 1000);
      payments.checkoutDeLaEtapa.mockResolvedValue({
        estado: 'vigente',
        pago: { amount: 27900, paymentUrl: 'https://mp.test/checkout/viejo' },
        vence,
      });
      const res = await http()
        .post(ruta())
        .set(como(RoleType.CUSTOMER))
        .expect(201);
      expect(res.body).toMatchObject({
        paymentUrl: 'https://mp.test/checkout/viejo',
        reused: true,
      });
      expect(payments.createCheckout).not.toHaveBeenCalled();
      expect(conciliacion.resolverCobro).not.toHaveBeenCalled();
    });

    it('si los renglones guardados no suman el total, va un solo renglón por el total', async () => {
      usar({ ...pedidoComun(), totalAmount: 27900.01 });
      await http().post(ruta()).set(como(RoleType.CUSTOMER)).expect(201);
      expect(payments.createCheckout).toHaveBeenCalledWith(
        expect.objectContaining({
          amount: 27900.01,
          items: [
            expect.objectContaining({ quantity: 1, unitPrice: 27900.01 }),
          ],
        }),
      );
    });
  });

  describe('400', () => {
    it('el id no es un UUID', async () => {
      await http()
        .post(ruta('no-es-uuid'))
        .set(como(RoleType.ADMIN))
        .expect(400);
      expect(payments.createCheckout).not.toHaveBeenCalled();
    });
  });

  it('401: sin token', async () => {
    await http().post(ruta()).expect(401);
  });

  describe('403', () => {
    it('el chofer no genera enlaces de pago', async () => {
      await http().post(ruta()).set(como(RoleType.DELIVERY)).expect(403);
      expect(payments.createCheckout).not.toHaveBeenCalled();
    });

    it('el super admin (modo soporte, sólo lectura) no genera enlaces', async () => {
      await http().post(ruta()).set(como(RoleType.SUPER_ADMIN)).expect(403);
      await http()
        .post(ruta())
        .set(como(RoleType.SUPER_ADMIN, { 'x-sin-empresa': 'si' }))
        .expect(403);
      expect(payments.createCheckout).not.toHaveBeenCalled();
    });

    it('un admin sin el permiso pedidos.gestionar', async () => {
      delActor = ['pedidos.ver'];
      await http().post(ruta()).set(como(RoleType.ADMIN)).expect(403);
      expect(payments.createCheckout).not.toHaveBeenCalled();
    });
  });

  it('404: pedido inexistente, de otro cliente o de otra distribuidora', async () => {
    orderService.assertLegible.mockRejectedValue(
      new NotFoundException('Pedido no encontrado'),
    );
    await http().post(ruta()).set(como(RoleType.CUSTOMER)).expect(404);
    expect(payments.createCheckout).not.toHaveBeenCalled();
  });

  describe('409', () => {
    it.each<[string, Partial<Order>, string]>([
      [
        'no es de Mercado Pago',
        { paymentMethod: PaymentMethod.CASH },
        'PAYMENT_NOT_MERCADOPAGO',
      ],
      [
        'ya está pagado',
        { paymentStatus: PaymentStatus.PAID },
        'ORDER_ALREADY_PAID',
      ],
      ['retenido por fraude', { paymentFraudHold: true }, 'ORDER_PAYMENT_HELD'],
      ['cancelado', { status: OrderStatus.CANCELLED }, 'ORDER_NOT_PAYABLE'],
      ['entregado', { status: OrderStatus.DELIVERED }, 'ORDER_NOT_PAYABLE'],
      ['en reparto', { status: OrderStatus.ACCEPTED }, 'ORDER_NOT_PAYABLE'],
      [
        'ya cobrado por la pasarela',
        { gatewayPaymentId: 'mp-1' },
        'ORDER_NOT_PAYABLE',
      ],
      [
        'venció el plazo del pedido',
        { createdAt: new Date(Date.now() - 2 * 3600 * 1000) },
        'PAYMENT_DEADLINE_PASSED',
      ],
    ])('%s', async (_caso, cambios, code) => {
      usar({ ...pedidoComun(), ...cambios });
      const res = await http()
        .post(ruta())
        .set(como(RoleType.CUSTOMER))
        .expect(409);
      expect(cuerpo(res).code).toBe(code);
      expect(typeof cuerpo(res).message).toBe('string');
      expect(payments.createCheckout).not.toHaveBeenCalled();
    });

    it('hay un pago de la etapa en curso en el registro (PAYMENT_IN_PROGRESS)', async () => {
      payments.checkoutDeLaEtapa.mockResolvedValue({
        estado: 'en_curso',
        pago: {},
      });
      const res = await http()
        .post(ruta())
        .set(como(RoleType.CUSTOMER))
        .expect(409);
      expect(cuerpo(res).code).toBe('PAYMENT_IN_PROGRESS');
    });

    it.each([
      ['esperar', 'PAYMENT_IN_PROGRESS'],
      ['aplicado', 'ORDER_ALREADY_PAID'],
      ['revisar', 'PAYMENT_NEEDS_REVIEW'],
    ])(
      'Mercado Pago responde «%s» → %s, sin armar otro enlace',
      async (veredicto, code) => {
        conciliacion.resolverCobro.mockResolvedValue(veredicto);
        const res = await http()
          .post(ruta())
          .set(como(RoleType.CUSTOMER))
          .expect(409);
        expect(cuerpo(res).code).toBe(code);
        expect(payments.createCheckout).not.toHaveBeenCalled();
      },
    );

    it('cerrojo: si con el pedido bloqueado cambió lo que hay que cobrar, no arma el enlace', async () => {
      usar(pedidoComun());
      bloqueado = {
        ...pedido,
        status: OrderStatus.RESERVED,
        depositAmount: 100,
      };
      const res = await http()
        .post(ruta())
        .set(como(RoleType.CUSTOMER))
        .expect(409);
      expect(cuerpo(res).code).toBe('PAYMENT_IN_PROGRESS');
      expect(payments.createCheckout).not.toHaveBeenCalled();
      expect(queryRunner.rollbackTransaction).toHaveBeenCalled();
    });

    it('cerrojo: con el lock, otro pedido de enlace ya lo armó: devuelve ése', async () => {
      payments.checkoutDeLaEtapa
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          estado: 'vigente',
          pago: {
            amount: 27900,
            paymentUrl: 'https://mp.test/checkout/del-otro',
          },
          vence: new Date(Date.now() + 600000),
        });
      const res = await http()
        .post(ruta())
        .set(como(RoleType.CUSTOMER))
        .expect(201);
      expect(cuerpo(res)).toMatchObject({
        paymentUrl: 'https://mp.test/checkout/del-otro',
        reused: true,
      });
      expect(payments.createCheckout).not.toHaveBeenCalled();
    });
  });

  describe('503', () => {
    it('Mercado Pago no responde la consulta previa (MERCADOPAGO_UNAVAILABLE)', async () => {
      conciliacion.resolverCobro.mockResolvedValue('sin_respuesta');
      const res = await http()
        .post(ruta())
        .set(como(RoleType.CUSTOMER))
        .expect(503);
      expect(cuerpo(res).code).toBe('MERCADOPAGO_UNAVAILABLE');
      expect(payments.createCheckout).not.toHaveBeenCalled();
    });

    it('Mercado Pago falla al armar la preferencia (MERCADOPAGO_UNAVAILABLE)', async () => {
      payments.createCheckout.mockRejectedValue(new Error('ETIMEDOUT'));
      const res = await http()
        .post(ruta())
        .set(como(RoleType.CUSTOMER))
        .expect(503);
      expect(cuerpo(res).code).toBe('MERCADOPAGO_UNAVAILABLE');
      expect(queryRunner.rollbackTransaction).toHaveBeenCalled();
    });
  });
});
