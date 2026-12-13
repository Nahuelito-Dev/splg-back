import {
  CanActivate,
  ConflictException,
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
import { CoverageZoneController } from './coverage-zone.controller';
import { CoverageZoneService } from './coverage-zone.service';
import { CoverageZone } from './entities/coverage-zone.entity';

const DIST = 'dist-a';
const ID = '6f1c1f0e-2c1d-4f4b-9a39-0a7b1d3f8a10';
const POLIGONO = [
  [-55.9, -27.36],
  [-55.88, -27.36],
  [-55.88, -27.38],
  [-55.9, -27.36],
];

class AuthDePrueba implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (!req.headers.authorization) {
      throw new UnauthorizedException('Sin token o token inválido');
    }
    const rol = req.headers['x-rol'] as RoleType;
    req.user = { user_id: 'u1', role: rol } as AuthenticatedUser;
    req.distributorId =
      rol === RoleType.SUPER_ADMIN
        ? ((req.headers['x-distributor'] as string | undefined) ?? null)
        : DIST;
    return true;
  }
}

/**
 * Zonas de cobertura por versión: la v1 conserva la validación anterior a los
 * topes y la v3 los aplica. Guards reales de rol y permiso, pipe de validación
 * y filtro global; el servicio se simula.
 */
describe('coverage-zones v1 y v3: alta y edición (matriz HTTP)', () => {
  let app: INestApplication<Server>;
  let permisos: string[];
  const zona = {
    coverageZoneId: ID,
    distributorId: DIST,
    name: 'Centro',
    area: { type: 'Polygon', coordinates: [POLIGONO] },
    surchargeType: 'percentage',
    surchargeValue: 0,
    priority: 0,
    isActive: true,
  } as unknown as CoverageZone;
  const servicio = { create: jest.fn(), update: jest.fn() };

  beforeAll(async () => {
    const modulo = await Test.createTestingModule({
      controllers: [CoverageZoneController],
      providers: [
        { provide: CoverageZoneService, useValue: servicio },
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
    permisos = ['catalogo.gestionar'];
    servicio.create.mockResolvedValue(zona);
    servicio.update.mockResolvedValue(zona);
  });

  type Version = 'v1' | 'v3';
  const llamar = (
    metodo: 'post' | 'patch',
    version: Version,
    rol: RoleType | null,
    body: object,
    ruta = '',
  ) => {
    const r = request(app.getHttpServer())[metodo](
      `/api/${version}/coverage-zones${ruta}`,
    );
    if (rol) r.set('Authorization', 'Bearer x').set('x-rol', rol);
    return r.send(body);
  };
  const alta = (v: Version, extra: object = {}, rol = RoleType.ADMIN) =>
    llamar('post', v, rol, { name: 'Centro', polygon: POLIGONO, ...extra });
  const edicion = (
    v: Version,
    body: object,
    rol: RoleType | null = RoleType.ADMIN,
  ) => llamar('patch', v, rol, body, `/${ID}`);
  const resultado = async (r: request.Test) => {
    const res = await r;
    return [res.status, (res.body as { code?: string }).code ?? null];
  };

  describe.each(['v1', 'v3'] as const)('POST /%s/coverage-zones', (v) => {
    const sinTopes = v === 'v1';

    it('201: alta con los datos básicos', async () => {
      const res = await alta(v, { priority: 9999, surchargeValue: 12.5 });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ name: 'Centro' });
      expect(servicio.create).toHaveBeenCalledTimes(1);
      const args = servicio.create.mock.calls[0] as unknown[];
      expect(args[1]).toBe(DIST);
      expect(args[2]).toBe(sinTopes ? false : undefined);
    });

    it(`${sinTopes ? '201' : '400'}: prioridad 10000`, async () => {
      expect((await alta(v, { priority: 10000 })).status).toBe(
        sinTopes ? 201 : 400,
      );
    });

    it(`${sinTopes ? '201' : '400'}: recargo con tres decimales`, async () => {
      expect((await alta(v, { surchargeValue: 1.234 })).status).toBe(
        sinTopes ? 201 : 400,
      );
    });

    it(`${sinTopes ? '201' : '400'}: recargo mayor al de la columna`, async () => {
      expect((await alta(v, { surchargeValue: 1e9 })).status).toBe(
        sinTopes ? 201 : 400,
      );
    });

    it(`${sinTopes ? '201' : '400'}: nombre en blanco`, async () => {
      expect((await alta(v, { name: '   ' })).status).toBe(
        sinTopes ? 201 : 400,
      );
    });

    it('400: reglas que valen en las dos versiones', async () => {
      expect((await alta(v, { priority: -1 })).status).toBe(400);
      expect((await alta(v, { surchargeValue: -1 })).status).toBe(400);
      expect(
        (await alta(v, { surchargeType: 'percentage', surchargeValue: 101 }))
          .status,
      ).toBe(400);
      expect((await alta(v, { polygon: [[1, 2]] })).status).toBe(400);
      expect((await alta(v, { color: 'rojo' })).status).toBe(400);
      expect((await alta(v, { name: undefined })).status).toBe(400);
    });

    it('401: sin token', async () => {
      expect(
        await resultado(
          llamar('post', v, null, { name: 'x', polygon: POLIGONO }),
        ),
      ).toEqual([401, null]);
    });

    it('403: rol de app y admin sin permiso de catálogo', async () => {
      expect((await alta(v, {}, RoleType.CUSTOMER)).status).toBe(403);
      permisos = ['pedidos.ver'];
      expect(await resultado(alta(v))).toEqual([403, 'PERMISSION_DENIED']);
      expect(servicio.create).not.toHaveBeenCalled();
    });

    it('400: super admin sin X-Distributor', async () => {
      expect(await resultado(alta(v, {}, RoleType.SUPER_ADMIN))).toEqual([
        400,
        'MISSING_DISTRIBUTOR',
      ]);
    });

    it('409: nombre o prioridad repetidos', async () => {
      servicio.create.mockRejectedValue(new ConflictException('repetida'));
      expect((await alta(v)).status).toBe(409);
    });
  });

  describe.each(['v1', 'v3'] as const)('PATCH /%s/coverage-zones/:id', (v) => {
    const sinTopes = v === 'v1';

    it('200: edita y delega con la distribuidora del admin', async () => {
      const res = await edicion(v, { name: 'Norte', priority: 5 });
      expect(res.status).toBe(200);
      const args = servicio.update.mock.calls[0] as unknown[];
      expect(args[0]).toBe(ID);
      expect(args[2]).toBe(DIST);
      expect(args[3]).toBe(sinTopes ? false : undefined);
    });

    it(`${sinTopes ? '200' : '400'}: prioridad 10000`, async () => {
      expect((await edicion(v, { priority: 10000 })).status).toBe(
        sinTopes ? 200 : 400,
      );
    });

    it(`${sinTopes ? '200' : '400'}: recargo con tres decimales`, async () => {
      expect((await edicion(v, { surchargeValue: 1.234 })).status).toBe(
        sinTopes ? 200 : 400,
      );
    });

    it(`${sinTopes ? '200' : '400'}: nombre en blanco`, async () => {
      expect((await edicion(v, { name: '  ' })).status).toBe(
        sinTopes ? 200 : 400,
      );
    });

    it('400: id que no es UUID, prioridad negativa y vigencia mal formada', async () => {
      expect(
        (await llamar('patch', v, RoleType.ADMIN, {}, '/abc')).status,
      ).toBe(400);
      expect((await edicion(v, { priority: -1 })).status).toBe(400);
      expect((await edicion(v, { validFrom: 'ayer' })).status).toBe(400);
    });

    it('401, 403 y 404', async () => {
      expect((await edicion(v, {}, null)).status).toBe(401);
      expect((await edicion(v, {}, RoleType.DELIVERY)).status).toBe(403);
      permisos = [];
      expect(await resultado(edicion(v, {}))).toEqual([
        403,
        'PERMISSION_DENIED',
      ]);
      permisos = ['catalogo.gestionar'];
      servicio.update.mockRejectedValue(new NotFoundException('no existe'));
      expect((await edicion(v, {})).status).toBe(404);
    });

    it('409: nombre o prioridad de otra zona activa', async () => {
      servicio.update.mockRejectedValue(new ConflictException('repetida'));
      expect((await edicion(v, { name: 'Norte' })).status).toBe(409);
    });
  });
});
