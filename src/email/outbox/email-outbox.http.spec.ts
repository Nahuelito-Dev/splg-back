import {
  CanActivate,
  ConflictException,
  ExecutionContext,
  HttpException,
  HttpStatus,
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
import { crearValidationPipe } from '../../common/validation/validation-pipe';
import { EmailOutboxController } from './email-outbox.controller';
import { EmailOutboxService } from './email-outbox.service';

const CORREO = '3f1c5a52-6a3e-4d6c-9a0e-2f7b6a1d9c11';
const PEDIDO = '9b1d7a52-1a3e-4d6c-9a0e-2f7b6a1d9c22';

/** Lo que hace el `AuthGuard` real: sin token, 401; con token, el usuario del rol pedido. */
class AuthDePrueba implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (!req.headers.authorization) {
      throw new UnauthorizedException('Sin token o token inválido');
    }
    const rol = req.headers['x-rol'] as RoleType;
    req.user = { user_id: 'u1', role: rol } as AuthenticatedUser;
    const encabezado = req.headers['x-distributor'];
    const conSesion =
      rol === RoleType.SUPER_ADMIN && typeof encabezado === 'string';
    if (conSesion) {
      req.supportSession = {
        id: 's1',
        distributorId: encabezado,
        scope: ['personal_data'],
        expiresAt: new Date(Date.now() + 60_000),
      };
    }
    req.distributorId =
      rol === RoleType.SUPER_ADMIN ? (conSesion ? encabezado : null) : 'dist-a';
    return true;
  }
}

/**
 * Matriz HTTP de la cola de correos (v3): 200, 202, 400, 401, 403 (rol,
 * permiso, sesión de soporte), 404, 409 y 429, con los guards reales de rol,
 * permiso y alcance, el pipe de validación y el filtro global. El servicio se
 * simula: su lógica se prueba aparte; acá, el código HTTP, el `code` y la
 * distribuidora y el actor que le llegan.
 */
describe('Cola de correos: matriz HTTP (v3)', () => {
  let app: INestApplication<Server>;
  let permisos: string[];
  const correos = {
    listar: jest.fn(),
    detalle: jest.fn(),
    reenviar: jest.fn(),
    descartar: jest.fn(),
  };

  beforeAll(async () => {
    const staff = {
      deUsuario: jest.fn(() =>
        Promise.resolve({ todos: false, rol: null, permisos }),
      ),
    };
    const modulo = await Test.createTestingModule({
      controllers: [EmailOutboxController],
      providers: [
        { provide: StaffPermissionsService, useValue: staff },
        { provide: EmailOutboxService, useValue: correos },
        Reflector,
        { provide: APP_GUARD, useClass: AuthDePrueba },
        { provide: APP_GUARD, useClass: RolesGuard },
        { provide: APP_GUARD, useClass: PermissionGuard },
        { provide: APP_GUARD, useClass: AlcanceGuard },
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
    permisos = ['auditoria.ver', 'avisos.reenviar'];
    correos.listar.mockReset().mockResolvedValue({
      data: [],
      total: 0,
      limit: 20,
      offset: 0,
    });
    correos.detalle.mockReset().mockResolvedValue({ id: CORREO });
    correos.reenviar
      .mockReset()
      .mockResolvedValue({ id: CORREO, status: 'pending' });
    correos.descartar
      .mockReset()
      .mockResolvedValue({ id: CORREO, status: 'discarded' });
  });

  const llamar = (
    metodo: 'get' | 'post',
    ruta: string,
    rol?: RoleType,
    distribuidora?: string,
  ) => {
    let r = request(app.getHttpServer())[metodo](ruta);
    if (rol) r = r.set('Authorization', 'Bearer t').set('X-Rol', rol);
    if (distribuidora) r = r.set('X-Distributor', distribuidora);
    return r;
  };
  const get = (ruta: string, rol?: RoleType, d?: string) =>
    llamar('get', ruta, rol, d);
  const post = (ruta: string, rol?: RoleType, d?: string) =>
    llamar('post', ruta, rol, d);

  const noExiste = () =>
    conCodigo(
      NotFoundException,
      404,
      'Correo no encontrado',
      CODIGOS_DE_ERROR.EMAIL_OUTBOX_NOT_FOUND,
    );

  describe('GET /api/v3/email-outbox', () => {
    const ruta = '/api/v3/email-outbox';

    it('200: el admin ve la cola de su distribuidora, con los filtros', async () => {
      await get(
        `${ruta}?status=failed&type=WELCOME&from=2026-11-01&to=2026-11-30&term=a***&orderId=${PEDIDO}&limit=5&offset=10`,
        RoleType.ADMIN,
      ).expect(200);
      expect(correos.listar).toHaveBeenCalledWith(
        'dist-a',
        expect.objectContaining({
          status: 'failed',
          type: 'WELCOME',
          from: '2026-11-01',
          to: '2026-11-30',
          orderId: PEDIDO,
          limit: 5,
          offset: 10,
        }),
      );
    });

    it('200: el super admin con sesión de soporte ve sólo la empresa de la sesión', async () => {
      await get(ruta, RoleType.SUPER_ADMIN, 'dist-b').expect(200);
      expect(correos.listar).toHaveBeenLastCalledWith(
        'dist-b',
        expect.anything(),
      );
    });

    it('403: el super admin sin sesión de soporte no tiene vista global', async () => {
      const r = await get(ruta, RoleType.SUPER_ADMIN).expect(403);
      expect(r.body).toMatchObject({ code: 'SUPPORT_SESSION_REQUIRED' });
      expect(correos.listar).not.toHaveBeenCalled();
    });

    it('200: un admin no elige otra distribuidora con el header', async () => {
      await get(ruta, RoleType.ADMIN, 'dist-b').expect(200);
      expect(correos.listar).toHaveBeenLastCalledWith(
        'dist-a',
        expect.anything(),
      );
    });

    it.each([
      ['status=perdido'],
      ['from=ayer'],
      ['to=2026-13-45'],
      ['orderId=no-es-uuid'],
      ['limit=0'],
      ['limit=101'],
      ['offset=-1'],
      ['offset=10001'],
    ])('400: filtro inválido (%s)', async (consulta) => {
      await get(`${ruta}?${consulta}`, RoleType.ADMIN).expect(400);
      expect(correos.listar).not.toHaveBeenCalled();
    });

    it('401: sin token', async () => {
      await get(ruta).expect(401);
    });

    it.each([RoleType.CUSTOMER, RoleType.DELIVERY])(
      '403: el rol %s no entra',
      async (rol) => {
        await get(ruta, rol).expect(403);
        expect(correos.listar).not.toHaveBeenCalled();
      },
    );

    it('403: un admin sin el permiso de auditoría', async () => {
      permisos = ['avisos.reenviar'];
      await get(ruta, RoleType.ADMIN).expect(403);
      expect(correos.listar).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/v3/email-outbox/:id', () => {
    const ruta = `/api/v3/email-outbox/${CORREO}`;

    it('200: el detalle, dentro de la distribuidora del admin', async () => {
      const r = await get(ruta, RoleType.ADMIN).expect(200);
      expect(r.body).toEqual({ id: CORREO });
      expect(correos.detalle).toHaveBeenCalledWith(CORREO, 'dist-a');
    });

    it('200: el super admin con sesión ve el de la empresa de la sesión', async () => {
      await get(ruta, RoleType.SUPER_ADMIN, 'dist-b').expect(200);
      expect(correos.detalle).toHaveBeenCalledWith(CORREO, 'dist-b');
    });

    it('400 INVALID_ID: el id no es un UUID', async () => {
      const r = await get('/api/v3/email-outbox/abc', RoleType.ADMIN).expect(
        400,
      );
      expect(r.body).toMatchObject({ code: 'INVALID_ID' });
      expect(correos.detalle).not.toHaveBeenCalled();
    });

    it('401: sin token', async () => {
      await get(ruta).expect(401);
    });

    it.each([RoleType.CUSTOMER, RoleType.DELIVERY])(
      '403: el rol %s no entra',
      async (rol) => {
        await get(ruta, rol).expect(403);
      },
    );

    it('403: un admin sin el permiso de auditoría', async () => {
      permisos = ['avisos.reenviar'];
      await get(ruta, RoleType.ADMIN).expect(403);
      expect(correos.detalle).not.toHaveBeenCalled();
    });

    it('403: el super admin sin sesión de soporte', async () => {
      await get(ruta, RoleType.SUPER_ADMIN).expect(403);
      expect(correos.detalle).not.toHaveBeenCalled();
    });

    it('404: correo inexistente o de otra distribuidora', async () => {
      correos.detalle.mockRejectedValue(noExiste());
      const r = await get(ruta, RoleType.ADMIN).expect(404);
      expect(r.body).toMatchObject({ code: 'EMAIL_OUTBOX_NOT_FOUND' });
    });
  });

  describe('POST /api/v3/email-outbox/:id/resend', () => {
    const ruta = `/api/v3/email-outbox/${CORREO}/resend`;

    it('202: lo vuelve a la cola con la distribuidora y el actor de la sesión', async () => {
      const r = await post(ruta, RoleType.ADMIN).expect(202);
      expect(r.body).toEqual({ id: CORREO, status: 'pending' });
      expect(correos.reenviar).toHaveBeenCalledWith(CORREO, 'dist-a', 'u1');
    });

    it('400 INVALID_ID: el id no es un UUID', async () => {
      const r = await post(
        '/api/v3/email-outbox/abc/resend',
        RoleType.ADMIN,
      ).expect(400);
      expect(r.body).toMatchObject({ code: 'INVALID_ID' });
      expect(correos.reenviar).not.toHaveBeenCalled();
    });

    it('401: sin token', async () => {
      await post(ruta).expect(401);
    });

    it.each([RoleType.CUSTOMER, RoleType.DELIVERY])(
      '403: el rol %s no entra',
      async (rol) => {
        await post(ruta, rol).expect(403);
        expect(correos.reenviar).not.toHaveBeenCalled();
      },
    );

    it('403: un admin que sólo tiene el permiso de ver la auditoría', async () => {
      permisos = ['auditoria.ver'];
      const r = await post(ruta, RoleType.ADMIN).expect(403);
      expect(r.body).toMatchObject({ code: 'PERMISSION_DENIED' });
      expect(correos.reenviar).not.toHaveBeenCalled();
    });

    it('403 SUPPORT_READ_ONLY: el super admin en modo soporte no escribe', async () => {
      const r = await post(ruta, RoleType.SUPER_ADMIN, 'dist-b').expect(403);
      expect(r.body).toMatchObject({ code: 'SUPPORT_READ_ONLY' });
      expect(correos.reenviar).not.toHaveBeenCalled();
    });

    it('403: el super admin sin sesión de soporte', async () => {
      await post(ruta, RoleType.SUPER_ADMIN).expect(403);
      expect(correos.reenviar).not.toHaveBeenCalled();
    });

    it('404: de otra distribuidora o inexistente', async () => {
      correos.reenviar.mockRejectedValue(noExiste());
      await post(ruta, RoleType.ADMIN).expect(404);
    });

    it('409 EMAIL_NOT_RESENDABLE: está pendiente o ya salió', async () => {
      correos.reenviar.mockRejectedValue(
        conCodigo(
          ConflictException,
          409,
          'El correo ya salió',
          CODIGOS_DE_ERROR.EMAIL_NOT_RESENDABLE,
        ),
      );
      const r = await post(ruta, RoleType.ADMIN).expect(409);
      expect(r.body).toMatchObject({ code: 'EMAIL_NOT_RESENDABLE' });
    });

    it('409 EMAIL_EXPIRED: el enlace venció', async () => {
      correos.reenviar.mockRejectedValue(
        conCodigo(
          ConflictException,
          409,
          'El enlace del correo venció: el cliente tiene que pedirlo de nuevo',
          CODIGOS_DE_ERROR.EMAIL_EXPIRED,
        ),
      );
      const r = await post(ruta, RoleType.ADMIN).expect(409);
      expect(r.body).toMatchObject({ code: 'EMAIL_EXPIRED' });
    });

    it('409 EMAIL_RECIPIENT_CHANGED: el destinatario ya no es el mismo', async () => {
      correos.reenviar.mockRejectedValue(
        conCodigo(
          ConflictException,
          409,
          'El destinatario ya no es el mismo',
          CODIGOS_DE_ERROR.EMAIL_RECIPIENT_CHANGED,
        ),
      );
      const r = await post(ruta, RoleType.ADMIN).expect(409);
      expect(r.body).toMatchObject({ code: 'EMAIL_RECIPIENT_CHANGED' });
    });

    it('429 EMAIL_RESEND_COOLDOWN: se reenvió hace instantes', async () => {
      correos.reenviar.mockRejectedValue(
        new HttpException(
          {
            statusCode: 429,
            message: 'Ya se reenvió hace instantes: esperá un minuto',
            code: CODIGOS_DE_ERROR.EMAIL_RESEND_COOLDOWN,
          },
          HttpStatus.TOO_MANY_REQUESTS,
        ),
      );
      const r = await post(ruta, RoleType.ADMIN).expect(429);
      expect(r.body).toMatchObject({ code: 'EMAIL_RESEND_COOLDOWN' });
    });
  });

  describe('POST /api/v3/email-outbox/:id/discard', () => {
    const ruta = `/api/v3/email-outbox/${CORREO}/discard`;

    it('200: lo descarta con la distribuidora y el actor de la sesión', async () => {
      const r = await post(ruta, RoleType.ADMIN).send({}).expect(200);
      expect(r.body).toEqual({ id: CORREO, status: 'discarded' });
      expect(correos.descartar).toHaveBeenCalledWith(CORREO, 'dist-a', 'u1');
    });

    it('200: acepta un motivo de hasta 200 caracteres', async () => {
      await post(ruta, RoleType.ADMIN)
        .send({ reason: 'El cliente ya lo resolvió' })
        .expect(200);
    });

    it('400: el motivo no es texto o pasa de 200 caracteres', async () => {
      await post(ruta, RoleType.ADMIN)
        .send({ reason: 'x'.repeat(201) })
        .expect(400);
      await post(ruta, RoleType.ADMIN).send({ reason: 5 }).expect(400);
      expect(correos.descartar).not.toHaveBeenCalled();
    });

    it('400 INVALID_ID: el id no es un UUID', async () => {
      const r = await post('/api/v3/email-outbox/abc/discard', RoleType.ADMIN)
        .send({})
        .expect(400);
      expect(r.body).toMatchObject({ code: 'INVALID_ID' });
    });

    it('401: sin token', async () => {
      await post(ruta).send({}).expect(401);
    });

    it.each([RoleType.CUSTOMER, RoleType.DELIVERY])(
      '403: el rol %s no entra',
      async (rol) => {
        await post(ruta, rol).send({}).expect(403);
        expect(correos.descartar).not.toHaveBeenCalled();
      },
    );

    it('403: un admin que sólo tiene el permiso de ver la auditoría', async () => {
      permisos = ['auditoria.ver'];
      await post(ruta, RoleType.ADMIN).send({}).expect(403);
      expect(correos.descartar).not.toHaveBeenCalled();
    });

    it('403 SUPPORT_READ_ONLY: el super admin en modo soporte no escribe', async () => {
      const r = await post(ruta, RoleType.SUPER_ADMIN, 'dist-b')
        .send({})
        .expect(403);
      expect(r.body).toMatchObject({ code: 'SUPPORT_READ_ONLY' });
    });

    it('404: de otra distribuidora o inexistente', async () => {
      correos.descartar.mockRejectedValue(noExiste());
      await post(ruta, RoleType.ADMIN).send({}).expect(404);
    });

    it('409 EMAIL_ALREADY_SENT: el correo ya salió', async () => {
      correos.descartar.mockRejectedValue(
        conCodigo(
          ConflictException,
          409,
          'El correo ya salió: no se puede descartar',
          CODIGOS_DE_ERROR.EMAIL_ALREADY_SENT,
        ),
      );
      const r = await post(ruta, RoleType.ADMIN).send({}).expect(409);
      expect(r.body).toMatchObject({ code: 'EMAIL_ALREADY_SENT' });
    });
  });
});
