import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  NotFoundException,
  UnauthorizedException,
  VERSION_NEUTRAL,
  VersioningType,
} from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import type { Server } from 'http';
import request from 'supertest';
import { PermissionGuard } from '../admin/guards/permission.guard';
import { StaffPermissionsService } from '../admin/staff-permissions.service';
import { RoleType } from '../common/constants/role-type.enum';
import type { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { GlobalExceptionFilter } from '../common/filters/global-exception.filter';
import { RolesGuard } from '../common/guards/roles.guard';
import { crearValidationPipe } from '../common/validation/validation-pipe';
import { UserPhotoService } from '../users/user-photo.service';
import { DeliveryController } from './delivery.controller';
import { DeliveryService } from './delivery.service';
import { Delivery } from './entities/delivery.entity';

const DIST = 'dist-a';
const ID = '6f1c1f0e-2c1d-4f4b-9a39-0a7b1d3f8a10';
const USER = '0b9f6a2e-5d0a-4c55-8d34-2f6f1c0d9e11';

class AuthDePrueba implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (!req.headers.authorization) {
      throw new UnauthorizedException('Sin token o token inválido');
    }
    const rol = req.headers['x-rol'] as RoleType;
    req.user = {
      user_id: (req.headers['x-user'] as string | undefined) ?? 'u1',
      role: rol,
    } as AuthenticatedUser;
    req.distributorId =
      rol === RoleType.SUPER_ADMIN
        ? ((req.headers['x-distributor'] as string | undefined) ?? null)
        : DIST;
    return true;
  }
}

/**
 * Choferes por versión: la v1 sigue devolviendo `isActive` (deprecado, alias de
 * `isEnabled`) y la v3 no. Guards reales de rol y permiso, pipe y filtro
 * global; el servicio se simula, salvo la regla de alcance, que es la real.
 */
describe('delivery v1 y v3: lecturas (matriz HTTP)', () => {
  let app: INestApplication<Server>;
  let permisos: string[];
  const chofer = {
    deliveryId: ID,
    distributorId: DIST,
    userId: USER,
    validated: true,
    isEnabled: false,
    isAvailable: false,
    balance: 0,
  } as Delivery;
  const real = new DeliveryService({} as never, {} as never, {} as never);
  const servicio = {
    findAll: jest.fn(),
    findActiveDeliveries: jest.fn(),
    findOne: jest.fn(),
    findOneByUserId: jest.fn(),
    assertAlcance: jest.fn(real.assertAlcance.bind(real)),
  };

  beforeAll(async () => {
    const modulo = await Test.createTestingModule({
      controllers: [DeliveryController],
      providers: [
        { provide: DeliveryService, useValue: servicio },
        {
          provide: UserPhotoService,
          useValue: { firmar: jest.fn().mockResolvedValue(undefined) },
        },
        {
          provide: StaffPermissionsService,
          useValue: {
            deUsuario: jest.fn(() =>
              Promise.resolve({ todos: false, rol: null, permisos }),
            ),
          },
        },
        Reflector,
        { provide: APP_GUARD, useClass: AuthDePrueba },
        { provide: APP_GUARD, useClass: RolesGuard },
        { provide: APP_GUARD, useClass: PermissionGuard },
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

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    permisos = ['personal.ver'];
    servicio.findAll.mockResolvedValue([[chofer], 1]);
    servicio.findActiveDeliveries.mockResolvedValue([[chofer], 1]);
    servicio.findOne.mockResolvedValue(chofer);
    servicio.findOneByUserId.mockResolvedValue(chofer);
  });

  type Version = 'v1' | 'v3';
  const leer = (
    v: Version,
    ruta: string,
    rol: RoleType | null,
    usuario?: string,
  ) => {
    const r = request(app.getHttpServer()).get(`/api/${v}/delivery${ruta}`);
    if (rol) r.set('Authorization', 'Bearer x').set('x-rol', rol);
    if (usuario) r.set('x-user', usuario);
    return r;
  };
  const resultado = async (r: request.Test) => {
    const res = await r;
    return [res.status, (res.body as { code?: string }).code ?? null];
  };

  const rutas = [
    ['', 'listado', true],
    ['/active', 'activos', true],
    [`/${ID}`, 'detalle', false],
    [`/user/${USER}`, 'detalle por usuario', false],
  ] as const;

  describe.each(['v1', 'v3'] as const)('GET /%s/delivery', (v) => {
    it.each(rutas)('200 %s: %s', async (ruta, _nombre, esLista) => {
      const res = await leer(v, ruta, RoleType.ADMIN);
      expect(res.status).toBe(200);
      const fila = (esLista ? (res.body as object[])[0] : res.body) as Record<
        string,
        unknown
      >;
      expect(fila.isEnabled).toBe(false);
      expect(fila.isAvailable).toBe(false);
      expect(Object.keys(fila).includes('isActive')).toBe(v === 'v1');
      expect(fila.isActive).toBe(v === 'v1' ? false : undefined);
    });

    it('200: X-Total-Count en las listas', async () => {
      const res = await leer(v, '', RoleType.ADMIN);
      expect(res.headers['x-total-count']).toBe('1');
    });

    it.each(['/abc', '/user/abc'])('400: id que no es UUID (%s)', async (r) => {
      expect(await resultado(leer(v, r, RoleType.ADMIN))).toEqual([
        400,
        'INVALID_ID',
      ]);
    });

    it('400: paginación inválida', async () => {
      expect((await leer(v, '?page=0', RoleType.ADMIN)).status).toBe(400);
    });

    it.each(rutas)('401 sin token: %s', async (ruta) => {
      expect((await leer(v, ruta, null)).status).toBe(401);
    });

    it('403: cliente, admin sin permiso y chofer en el listado', async () => {
      expect((await leer(v, '', RoleType.CUSTOMER)).status).toBe(403);
      expect((await leer(v, '', RoleType.DELIVERY)).status).toBe(403);
      permisos = ['pedidos.ver'];
      expect(await resultado(leer(v, '', RoleType.ADMIN))).toEqual([
        403,
        'PERMISSION_DENIED',
      ]);
    });

    it('403: un chofer no lee el perfil de otro y sí el propio', async () => {
      expect((await leer(v, `/${ID}`, RoleType.DELIVERY, 'otro')).status).toBe(
        403,
      );
      expect((await leer(v, `/${ID}`, RoleType.DELIVERY, USER)).status).toBe(
        200,
      );
    });

    it('404: el chofer no existe o es de otra distribuidora', async () => {
      servicio.findOne.mockResolvedValueOnce({
        ...chofer,
        distributorId: 'dist-b',
      });
      expect((await leer(v, `/${ID}`, RoleType.ADMIN)).status).toBe(404);
      servicio.findOne.mockRejectedValueOnce(
        new NotFoundException('no existe'),
      );
      expect((await leer(v, `/${ID}`, RoleType.ADMIN)).status).toBe(404);
      servicio.findOneByUserId.mockRejectedValueOnce(
        new NotFoundException('no existe'),
      );
      expect((await leer(v, `/user/${USER}`, RoleType.ADMIN)).status).toBe(404);
    });
  });
});
