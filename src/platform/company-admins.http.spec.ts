import {
  CanActivate,
  ConflictException,
  ExecutionContext,
  INestApplication,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  VERSION_NEUTRAL,
  VersioningType,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import type { Server } from 'http';
import request from 'supertest';
import { RoleType } from '../common/constants/role-type.enum';
import type { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { GlobalExceptionFilter } from '../common/filters/global-exception.filter';
import { RolesGuard } from '../common/guards/roles.guard';
import { crearValidationPipe } from '../common/validation/validation-pipe';
import {
  AccesoPedidoHacePoco,
  CompanyAdminsService,
} from './application/company-admins.service';
import { CompanyAdminsController } from './company-admins.controller';

const EMPRESA = '11111111-1111-4111-8111-111111111111';
const CUENTA = '22222222-2222-4222-8222-222222222222';
const MOTIVO = 'Lo pidió la empresa';
const ALTA = {
  fullName: 'Ana Pérez',
  email: 'ana@gas.test',
  reason: MOTIVO,
};

class AuthDePrueba implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (!req.headers.authorization) {
      throw new UnauthorizedException('Sin token o token inválido');
    }
    req.user = {
      user_id: 'u1',
      role: req.headers['x-rol'] as RoleType,
    } as AuthenticatedUser;
    return true;
  }
}

describe('Administradores de una empresa: /v3/platform/companies/:id/admins', () => {
  let app: INestApplication<Server>;
  const servicio = {
    crear: jest.fn(),
    reenviarAcceso: jest.fn(),
    bloquear: jest.fn(),
  };

  beforeAll(async () => {
    const modulo = await Test.createTestingModule({
      controllers: [CompanyAdminsController],
      providers: [
        { provide: CompanyAdminsService, useValue: servicio },
        { provide: APP_GUARD, useClass: AuthDePrueba },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();
    app = modulo.createNestApplication<INestApplication<Server>>();
    app.setGlobalPrefix('api');
    app.enableVersioning({
      type: VersioningType.URI,
      defaultVersion: [VERSION_NEUTRAL, '1'],
    });
    app.useGlobalFilters(new GlobalExceptionFilter(app.getHttpAdapter()));
    app.useGlobalPipes(crearValidationPipe());
    await app.listen(0, '127.0.0.1');
  });
  afterAll(() => app.close());
  beforeEach(() => {
    servicio.crear.mockReset().mockResolvedValue({ userId: CUENTA });
    servicio.reenviarAcceso
      .mockReset()
      .mockResolvedValue({ userId: CUENTA, queued: true });
    servicio.bloquear
      .mockReset()
      .mockResolvedValue({ userId: CUENTA, blocked: true, changed: true });
  });

  type Verbo = 'post' | 'patch';
  const pedir = (
    verbo: Verbo,
    ruta: string,
    cuerpo: object,
    rol: RoleType | null = RoleType.SUPER_ADMIN,
  ) => {
    const r = request(app.getHttpServer())[verbo](
      `/api/v3/platform/companies/${ruta}`,
    );
    if (rol) void r.set('authorization', 'Bearer x').set('x-rol', rol);
    return r.send(cuerpo);
  };

  const RUTAS: Array<[Verbo, string, object, keyof typeof servicio]> = [
    ['post', `${EMPRESA}/admins`, ALTA, 'crear'],
    [
      'post',
      `${EMPRESA}/admins/${CUENTA}/access-link`,
      { reason: MOTIVO },
      'reenviarAcceso',
    ],
    [
      'patch',
      `${EMPRESA}/admins/${CUENTA}/block`,
      { blocked: true, reason: MOTIVO },
      'bloquear',
    ],
  ];

  describe.each(RUTAS)('%s %s', (verbo, ruta, cuerpo, metodo) => {
    it('401 sin token', async () => {
      await pedir(verbo, ruta, cuerpo, null).expect(401);
      expect(servicio[metodo]).not.toHaveBeenCalled();
    });

    it.each([RoleType.ADMIN, RoleType.DELIVERY, RoleType.CUSTOMER])(
      '403 para %s',
      async (rol) => {
        await pedir(verbo, ruta, cuerpo, rol).expect(403);
        expect(servicio[metodo]).not.toHaveBeenCalled();
      },
    );

    it('404 si el servicio no encuentra la empresa o la cuenta', async () => {
      servicio[metodo].mockRejectedValue(new NotFoundException('No existe'));
      await pedir(verbo, ruta, cuerpo).expect(404);
    });

    it('409 si el servicio lo rechaza por el estado', async () => {
      servicio[metodo].mockRejectedValue(new ConflictException('No se puede'));
      await pedir(verbo, ruta, cuerpo).expect(409);
    });

    it('400 con un id de empresa que no es un UUID', async () => {
      await pedir(verbo, ruta.replace(EMPRESA, 'x'), cuerpo).expect(400);
      expect(servicio[metodo]).not.toHaveBeenCalled();
    });

    it.each([
      ['falta', undefined],
      ['no es texto', 12345],
      ['tiene 4 caracteres sin los espacios de las puntas', '  abcd  '],
      ['pasa de 500', 'x'.repeat(501)],
    ])('400 si el motivo %s', async (_caso, reason) => {
      await pedir(verbo, ruta, { ...cuerpo, reason }).expect(400);
      expect(servicio[metodo]).not.toHaveBeenCalled();
    });

    it('400 con un campo que no corresponde', async () => {
      await pedir(verbo, ruta, { ...cuerpo, password: 'Test1234' }).expect(400);
      expect(servicio[metodo]).not.toHaveBeenCalled();
    });

    it('no existe en la v2', async () => {
      await request(app.getHttpServer())
        [verbo](`/api/v2/platform/companies/${ruta}`)
        .set('authorization', 'Bearer x')
        .set('x-rol', RoleType.SUPER_ADMIN)
        .send(cuerpo)
        .expect(404);
    });
  });

  it('alta: 201 con los datos recortados y el correo en minúsculas', async () => {
    await pedir('post', `${EMPRESA}/admins`, {
      fullName: '  Ana Pérez ',
      email: ' ANA@gas.test ',
      phoneNumber: ' +5493764000000 ',
      reason: `  ${MOTIVO} `,
    }).expect(201);
    expect(servicio.crear).toHaveBeenCalledWith(EMPRESA, {
      ...ALTA,
      phoneNumber: '+5493764000000',
    });
  });

  it.each([
    ['nombre de una letra', { fullName: ' A ' }],
    ['nombre con signos de etiqueta', { fullName: 'Ana <b>' }],
    ['nombre que falta', { fullName: undefined }],
    ['correo inválido', { email: 'ana' }],
    ['correo que falta', { email: undefined }],
    ['teléfono que no es E.164', { phoneNumber: '3764000000' }],
  ])('alta: 400 con %s', async (_caso, cambio) => {
    await pedir('post', `${EMPRESA}/admins`, { ...ALTA, ...cambio }).expect(
      400,
    );
    expect(servicio.crear).not.toHaveBeenCalled();
  });

  it('alta: 503 si el servicio de cuentas no responde', async () => {
    servicio.crear.mockRejectedValue(
      new ServiceUnavailableException('No respondió'),
    );
    await pedir('post', `${EMPRESA}/admins`, ALTA).expect(503);
  });

  it('acceso: 202 sin el enlace en la respuesta', async () => {
    const r = await pedir('post', `${EMPRESA}/admins/${CUENTA}/access-link`, {
      reason: MOTIVO,
    }).expect(202);
    expect(r.body).toEqual({ userId: CUENTA, queued: true });
    expect(servicio.reenviarAcceso).toHaveBeenCalledWith(
      EMPRESA,
      CUENTA,
      MOTIVO,
    );
  });

  it('acceso: 429 con Retry-After si se pidió hace poco', async () => {
    servicio.reenviarAcceso.mockRejectedValue(new AccesoPedidoHacePoco(240));
    const r = await pedir('post', `${EMPRESA}/admins/${CUENTA}/access-link`, {
      reason: MOTIVO,
    }).expect(429);
    expect(r.headers['retry-after']).toBe('240');
    expect(r.body).toMatchObject({
      code: 'COMPANY_ADMIN_ACCESS_LINK_COOLDOWN',
    });
  });

  it('bloqueo: 200 y pasa el estado pedido', async () => {
    await pedir('patch', `${EMPRESA}/admins/${CUENTA}/block`, {
      blocked: false,
      reason: MOTIVO,
    }).expect(200);
    expect(servicio.bloquear).toHaveBeenCalledWith(
      EMPRESA,
      CUENTA,
      false,
      MOTIVO,
    );
  });

  it.each([
    ['falta', undefined],
    ['es un texto', 'true'],
    ['es un número', 1],
  ])('bloqueo: 400 si `blocked` %s', async (_caso, blocked) => {
    await pedir('patch', `${EMPRESA}/admins/${CUENTA}/block`, {
      blocked,
      reason: MOTIVO,
    }).expect(400);
    expect(servicio.bloquear).not.toHaveBeenCalled();
  });

  it.each([
    ['post', 'access-link'],
    ['patch', 'block'],
  ] as const)('400 con una cuenta que no es un UUID (%s %s)', async (v, r) => {
    await pedir(v, `${EMPRESA}/admins/x/${r}`, {
      blocked: true,
      reason: MOTIVO,
    }).expect(400);
  });
});
