import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  NotFoundException,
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
import { AdminNotificationsController } from './admin-notifications.controller';
import { AdminNotificationsV3Controller } from './admin-notifications-v3.controller';
import { AdminNotificationsService } from './admin-notifications.service';

const ID = '3f1c5a52-6a3e-4d6c-9a0e-2f7b6a1d9c11';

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
    req.distributorId = (req.headers['x-empresa'] as string) ?? null;
    return true;
  }
}

describe('Bandeja de avisos: /v3/admin-notifications', () => {
  let app: INestApplication<Server>;
  let service: Record<string, jest.Mock>;

  beforeAll(async () => {
    service = {
      listar: jest.fn(),
      listarV3: jest.fn(),
      contarSinLeer: jest.fn(),
      contarSinLeerV3: jest.fn(),
      marcarLeido: jest.fn(),
      marcarLeidoV3: jest.fn(),
      marcarTodosLeidos: jest.fn(),
    };
    const modulo = await Test.createTestingModule({
      controllers: [
        AdminNotificationsController,
        AdminNotificationsV3Controller,
      ],
      providers: [
        { provide: AdminNotificationsService, useValue: service },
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
    jest.clearAllMocks();
    service.listarV3.mockResolvedValue({ items: [], total: 0 });
    service.contarSinLeerV3.mockResolvedValue({
      count: 0,
      byCategory: {
        processes: 0,
        leads: 0,
        support: 0,
        companies: 0,
        integrations: 0,
        operations: 0,
      },
    });
    service.marcarTodosLeidos.mockResolvedValue({ updated: 2 });
    service.marcarLeidoV3.mockResolvedValue({ id: ID, category: 'leads' });
  });

  const BASE = '/api/v3/admin-notifications';
  const pedir = (
    metodo: 'get' | 'patch',
    ruta = '',
    rol: RoleType | null = RoleType.ADMIN,
    empresa: string | null = 'd1',
  ) => {
    const r = request(app.getHttpServer())[metodo](`${BASE}${ruta}`);
    if (rol) {
      r.set('Authorization', 'Bearer x').set('x-rol', rol);
      if (empresa) r.set('x-empresa', empresa);
    }
    return r;
  };

  describe('GET /', () => {
    it('200: lista con el tema y la empresa del token (aislamiento)', async () => {
      await pedir('get', '?category=processes&unread=true&limit=5&offset=10')
        .expect(200)
        .expect({ items: [], total: 0 });
      expect(service.listarV3).toHaveBeenCalledWith('u1', 'd1', {
        category: 'processes',
        unread: true,
        limit: 5,
        offset: 10,
      });
    });

    it('200: el super admin fuera del modo soporte (sin empresa) ve la bandeja de la plataforma', async () => {
      await pedir('get', '', RoleType.SUPER_ADMIN, null).expect(200);
      expect(service.listarV3).toHaveBeenCalledWith('u1', null, {
        limit: 20,
        offset: 0,
      });
    });

    it.each([
      ['un tema que no existe', '?category=todo'],
      ['un tema vacío', '?category='],
      ['un tema en mayúsculas', '?category=Processes'],
      ['unread que no es booleano', '?unread=quizas'],
      ['un límite fuera de rango', '?limit=101'],
      ['un offset negativo', '?offset=-1'],
    ])('400: %s', async (_caso, query) => {
      await pedir('get', query).expect(400);
      expect(service.listarV3).not.toHaveBeenCalled();
    });

    it('401: sin token', async () => {
      await pedir('get', '', null).expect(401);
    });

    it.each([RoleType.CUSTOMER, RoleType.DELIVERY])(
      '403: el rol %s no ve la bandeja',
      async (rol) => {
        await pedir('get', '', rol).expect(403);
        expect(service.listarV3).not.toHaveBeenCalled();
      },
    );
  });

  describe('GET /unread-count', () => {
    it('200: devuelve el total y los seis temas', async () => {
      const r = await pedir('get', '/unread-count').expect(200);
      expect(
        Object.keys((r.body as { byCategory: object }).byCategory),
      ).toEqual([
        'processes',
        'leads',
        'support',
        'companies',
        'integrations',
        'operations',
      ]);
      expect(service.contarSinLeerV3).toHaveBeenCalledWith('u1', 'd1');
    });

    it('401: sin token', async () => {
      await pedir('get', '/unread-count', null).expect(401);
    });

    it('403: un cliente no cuenta avisos', async () => {
      await pedir('get', '/unread-count', RoleType.CUSTOMER).expect(403);
    });
  });

  describe('PATCH /read-all', () => {
    it('200: sin tema marca todos', async () => {
      await pedir('patch', '/read-all').expect(200).expect({ updated: 2 });
      expect(service.marcarTodosLeidos).toHaveBeenCalledWith(
        'u1',
        'd1',
        undefined,
      );
    });

    it('200: con tema marca sólo ese tema', async () => {
      await pedir('patch', '/read-all?category=leads').expect(200);
      expect(service.marcarTodosLeidos).toHaveBeenCalledWith(
        'u1',
        'd1',
        'leads',
      );
    });

    it('400: un tema que no es del vocabulario', async () => {
      await pedir('patch', '/read-all?category=todo').expect(400);
      expect(service.marcarTodosLeidos).not.toHaveBeenCalled();
    });

    it('401: sin token', async () => {
      await pedir('patch', '/read-all', null).expect(401);
    });

    it('403: un chofer no marca avisos', async () => {
      await pedir('patch', '/read-all', RoleType.DELIVERY).expect(403);
    });
  });

  describe('PATCH /:id/read', () => {
    it('200: devuelve el aviso con su tema', async () => {
      await pedir('patch', `/${ID}/read`)
        .expect(200)
        .expect({ id: ID, category: 'leads' });
      expect(service.marcarLeidoV3).toHaveBeenCalledWith('u1', 'd1', ID);
    });

    it('400: el id no es un UUID', async () => {
      await pedir('patch', '/no-es-uuid/read').expect(400);
    });

    it('401: sin token', async () => {
      await pedir('patch', `/${ID}/read`, null).expect(401);
    });

    it('403: un cliente no marca avisos', async () => {
      await pedir('patch', `/${ID}/read`, RoleType.CUSTOMER).expect(403);
    });

    it('404: un aviso inexistente o de otra empresa', async () => {
      service.marcarLeidoV3.mockRejectedValue(
        new NotFoundException('No existe ese aviso'),
      );
      await pedir(
        'patch',
        `/${ID}/read`,
        RoleType.ADMIN,
        'otra-empresa',
      ).expect(404);
      expect(service.marcarLeidoV3).toHaveBeenCalledWith(
        'u1',
        'otra-empresa',
        ID,
      );
    });
  });

  it('la v2 sigue sirviendo su forma, sin tema', async () => {
    service.listar.mockResolvedValue({ items: [], total: 0 });
    await request(app.getHttpServer())
      .get('/api/v2/admin-notifications?category=todo')
      .set('Authorization', 'Bearer x')
      .set('x-rol', RoleType.ADMIN)
      .expect(400);
    await request(app.getHttpServer())
      .get('/api/v2/admin-notifications')
      .set('Authorization', 'Bearer x')
      .set('x-rol', RoleType.ADMIN)
      .expect(200);
    expect(service.listar).toHaveBeenCalledTimes(1);
    expect(service.listarV3).not.toHaveBeenCalled();
  });
});
