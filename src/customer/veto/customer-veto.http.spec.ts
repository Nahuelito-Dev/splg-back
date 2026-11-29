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
import { PermissionGuard } from '../../admin/guards/permission.guard';
import { StaffPermissionsService } from '../../admin/staff-permissions.service';
import { RoleType } from '../../common/constants/role-type.enum';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { CODIGOS_DE_ERROR, conCodigo } from '../../common/errors/con-codigo';
import { GlobalExceptionFilter } from '../../common/filters/global-exception.filter';
import { AlcanceGuard } from '../../common/guards/alcance.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import type { Permiso } from '../../common/permisos/catalogo';
import { crearValidationPipe } from '../../common/validation/validation-pipe';
import { CustomerVetoController } from './customer-veto.controller';
import { VetoDeClientesService } from './veto-de-clientes.service';

const D = '3f1c5a52-6a3e-4d6c-9a0e-2f7b6a1d9c11';
const YO = '0d6f0c34-8b7e-4c1a-9f3b-5a2e7d9c1b20';
const CLIENTE = '55555555-6666-4777-8888-999999999999';

/**
 * `AuthGuard` reducido a headers: sin token 401; el rol sale de `x-rol`, los
 * permisos de `x-permisos` y la sesión de soporte de `x-sesion-soporte`.
 */
class AuthDePrueba implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (!req.headers.authorization) {
      throw new UnauthorizedException('Sin token o token inválido');
    }
    const soporte = req.headers['x-sesion-soporte'] === 'si';
    req.user = {
      user_id: YO,
      email: 'yo@splg.com',
      role: req.headers['x-rol'] as RoleType,
      distributor_id: D,
      support_session_id: soporte ? 's1' : null,
    } as AuthenticatedUser;
    req.distributorId = req.headers['x-sin-empresa'] ? null : D;
    if (soporte) {
      req.supportSession = { id: 's1', scope: [] } as never;
    }
    return true;
  }
}

describe('Veto de clientes: matriz HTTP (POST/DELETE /v3/customers/:id/veto, GET /vetos)', () => {
  let app: INestApplication<Server>;
  const veto = {
    vetoId: 'v-1',
    userId: CLIENTE,
    distributorId: D,
    reason: 'Maltrató al chofer',
    vetoedByUserId: YO,
    vetoedAt: new Date('2026-11-26T12:00:00Z'),
    liftedAt: null,
    liftedByUserId: null,
  };
  const vetos = {
    vetar: jest.fn(),
    levantar: jest.fn(),
    historial: jest.fn(),
  };
  let delActor: Permiso[];

  beforeAll(async () => {
    const modulo = await Test.createTestingModule({
      controllers: [CustomerVetoController],
      providers: [
        { provide: VetoDeClientesService, useValue: vetos },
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

  beforeEach(() => {
    delActor = ['clientes.gestionar', 'clientes.ver'];
    vetos.vetar.mockResolvedValue(veto);
    vetos.levantar.mockResolvedValue({
      ...veto,
      liftedAt: new Date('2026-11-27T12:00:00Z'),
      liftedByUserId: YO,
    });
    vetos.historial.mockResolvedValue([veto]);
  });

  const como = (
    rol: RoleType,
    extra: Record<string, string> = {},
  ): Record<string, string> => ({
    authorization: 'Bearer x',
    'x-rol': rol,
    ...extra,
  });
  const http = () => request(app.getHttpServer());
  const ruta = (id = CLIENTE) => `/api/v3/customers/${id}/veto`;
  const motivo = { reason: 'Maltrató al chofer' };
  const cuerpoDe = (res: { body: unknown }) =>
    res.body as Record<string, unknown>;

  describe('POST /v3/customers/:id/veto', () => {
    it('201: el admin con clientes.gestionar veta con motivo, con su empresa y su usuario', async () => {
      const res = await http()
        .post(ruta())
        .set(como(RoleType.ADMIN))
        .send(motivo)
        .expect(201);
      expect(res.body).toMatchObject({
        vetoId: 'v-1',
        reason: 'Maltrató al chofer',
        liftedAt: null,
      });
      expect(vetos.vetar).toHaveBeenCalledWith(
        CLIENTE,
        D,
        YO,
        'Maltrató al chofer',
      );
    });

    it('el motivo se recorta antes de guardarse', async () => {
      await http()
        .post(ruta())
        .set(como(RoleType.ADMIN))
        .send({ reason: '   Maltrató al chofer  ' })
        .expect(201);
      expect(vetos.vetar).toHaveBeenCalledWith(
        CLIENTE,
        D,
        YO,
        'Maltrató al chofer',
      );
    });

    it.each([
      ['sin motivo', {}],
      ['motivo vacío', { reason: '' }],
      ['motivo sólo con espacios', { reason: '    ' }],
      ['motivo que no es texto', { reason: 5 }],
      ['motivo de más de 500 caracteres', { reason: 'x'.repeat(501) }],
      ['un campo que no existe', { ...motivo, extra: true }],
    ])('400: %s', async (_caso, cuerpo) => {
      await http()
        .post(ruta())
        .set(como(RoleType.ADMIN))
        .send(cuerpo)
        .expect(400);
      expect(vetos.vetar).not.toHaveBeenCalled();
    });

    it('400: el id no es un UUID', async () => {
      await http()
        .post(ruta('no-es-uuid'))
        .set(como(RoleType.ADMIN))
        .send(motivo)
        .expect(400);
    });

    it('401: sin token', async () => {
      await http().post(ruta()).send(motivo).expect(401);
    });

    it('403: un cliente, un chofer', async () => {
      for (const rol of [RoleType.CUSTOMER, RoleType.DELIVERY]) {
        await http().post(ruta()).set(como(rol)).send(motivo).expect(403);
      }
      expect(vetos.vetar).not.toHaveBeenCalled();
    });

    it('403 PERMISSION_DENIED: un admin sin clientes.gestionar (aunque pueda ver)', async () => {
      delActor = ['clientes.ver'];
      const res = await http()
        .post(ruta())
        .set(como(RoleType.ADMIN))
        .send(motivo)
        .expect(403);
      expect(cuerpoDe(res)).toMatchObject({ code: 'PERMISSION_DENIED' });
      expect(vetos.vetar).not.toHaveBeenCalled();
    });

    it('403: el administrador general NO veta, ni con sesión de soporte ni sin ella (sólo el admin de la empresa)', async () => {
      await http()
        .post(ruta())
        .set(como(RoleType.SUPER_ADMIN, { 'x-sesion-soporte': 'si' }))
        .send(motivo)
        .expect(403);
      await http()
        .post(ruta())
        .set(como(RoleType.SUPER_ADMIN))
        .send(motivo)
        .expect(403);
      expect(vetos.vetar).not.toHaveBeenCalled();
    });

    it('404: el cliente no existe o es de otra empresa', async () => {
      vetos.vetar.mockRejectedValue(
        new NotFoundException('Cliente no encontrado'),
      );
      await http()
        .post(ruta())
        .set(como(RoleType.ADMIN))
        .send(motivo)
        .expect(404);
    });

    it('409 CUSTOMER_ALREADY_VETOED: ya está vetado', async () => {
      vetos.vetar.mockRejectedValue(
        conCodigo(
          ConflictException,
          409,
          'El cliente ya está vetado por esta distribuidora',
          CODIGOS_DE_ERROR.CUSTOMER_ALREADY_VETOED,
        ),
      );
      const res = await http()
        .post(ruta())
        .set(como(RoleType.ADMIN))
        .send(motivo)
        .expect(409);
      expect(cuerpoDe(res)).toMatchObject({ code: 'CUSTOMER_ALREADY_VETOED' });
    });
  });

  describe('DELETE /v3/customers/:id/veto', () => {
    it('200: levanta el veto y responde con el veto levantado (quién y cuándo)', async () => {
      const res = await http()
        .delete(ruta())
        .set(como(RoleType.ADMIN))
        .expect(200);
      expect(res.body).toMatchObject({
        vetoId: 'v-1',
        liftedByUserId: YO,
        liftedAt: expect.any(String) as string,
      });
      expect(vetos.levantar).toHaveBeenCalledWith(CLIENTE, D, YO);
    });

    it('400: el id no es un UUID', async () => {
      await http()
        .delete(ruta('no-es-uuid'))
        .set(como(RoleType.ADMIN))
        .expect(400);
    });

    it('401: sin token', async () => {
      await http().delete(ruta()).expect(401);
    });

    it('403: cliente, admin sin clientes.gestionar y administrador general (con o sin soporte)', async () => {
      await http().delete(ruta()).set(como(RoleType.CUSTOMER)).expect(403);
      delActor = ['clientes.ver'];
      await http().delete(ruta()).set(como(RoleType.ADMIN)).expect(403);
      await http()
        .delete(ruta())
        .set(como(RoleType.SUPER_ADMIN, { 'x-sesion-soporte': 'si' }))
        .expect(403);
      await http().delete(ruta()).set(como(RoleType.SUPER_ADMIN)).expect(403);
      expect(vetos.levantar).not.toHaveBeenCalled();
    });

    it('404: el cliente no existe o es de otra empresa', async () => {
      vetos.levantar.mockRejectedValue(
        new NotFoundException('Cliente no encontrado'),
      );
      await http().delete(ruta()).set(como(RoleType.ADMIN)).expect(404);
    });

    it('409 CUSTOMER_NOT_VETOED: no estaba vetado', async () => {
      vetos.levantar.mockRejectedValue(
        conCodigo(
          ConflictException,
          409,
          'El cliente no está vetado por esta distribuidora',
          CODIGOS_DE_ERROR.CUSTOMER_NOT_VETOED,
        ),
      );
      const res = await http()
        .delete(ruta())
        .set(como(RoleType.ADMIN))
        .expect(409);
      expect(cuerpoDe(res)).toMatchObject({ code: 'CUSTOMER_NOT_VETOED' });
    });
  });

  describe('GET /v3/customers/:id/vetos', () => {
    const historia = (id = CLIENTE) => `/api/v3/customers/${id}/vetos`;

    it('200: la historia, con permiso de ver (no hace falta gestionar)', async () => {
      delActor = ['clientes.ver'];
      const res = await http()
        .get(historia())
        .set(como(RoleType.ADMIN))
        .expect(200);
      expect(res.body).toEqual([expect.objectContaining({ vetoId: 'v-1' })]);
      expect(vetos.historial).toHaveBeenCalledWith(CLIENTE, D);
    });

    it('el administrador general sin sesión de soporte: 403 SUPPORT_SESSION_REQUIRED', async () => {
      const res = await http()
        .get(historia())
        .set(como(RoleType.SUPER_ADMIN))
        .expect(403);
      expect(cuerpoDe(res)).toMatchObject({ code: 'SUPPORT_SESSION_REQUIRED' });
    });

    it('el administrador general con sesión de soporte la lee (es lectura)', async () => {
      await http()
        .get(historia())
        .set(como(RoleType.SUPER_ADMIN, { 'x-sesion-soporte': 'si' }))
        .expect(200);
    });

    it('400 id inválido, 401 sin token, 403 cliente y admin sin permiso, 404 ajeno', async () => {
      await http().get(historia('x')).set(como(RoleType.ADMIN)).expect(400);
      await http().get(historia()).expect(401);
      await http().get(historia()).set(como(RoleType.CUSTOMER)).expect(403);
      delActor = [];
      await http().get(historia()).set(como(RoleType.ADMIN)).expect(403);
      delActor = ['clientes.ver'];
      vetos.historial.mockRejectedValue(
        new NotFoundException('Cliente no encontrado'),
      );
      await http().get(historia()).set(como(RoleType.ADMIN)).expect(404);
    });
  });
});
