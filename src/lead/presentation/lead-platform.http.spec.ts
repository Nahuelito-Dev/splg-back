import {
  CanActivate,
  ConflictException,
  ExecutionContext,
  INestApplication,
  NotFoundException,
  UnauthorizedException,
  UnprocessableEntityException,
  VERSION_NEUTRAL,
  VersioningType,
} from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import type { Server } from 'http';
import { Readable } from 'stream';
import request from 'supertest';
import { RoleType } from '../../common/constants/role-type.enum';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { conCodigo } from '../../common/errors/con-codigo';
import { GlobalExceptionFilter } from '../../common/filters/global-exception.filter';
import { AlcanceGuard } from '../../common/guards/alcance.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { crearValidationPipe } from '../../common/validation/validation-pipe';
import { LeadCommandsService } from '../application/lead-commands.service';
import { LeadExportService } from '../application/lead-export.service';
import { LeadQueriesService } from '../application/lead-queries.service';
import { LeadStatus } from '../domain/lead.enums';
import { LeadPlatformController } from './lead-platform.controller';

const LEAD = '9b1d7a52-1a3e-4d6c-9a0e-2f7b6a1d9c22';
const USUARIO = 'u-super';

/** Lo que hace el `AuthGuard` real: sin token, 401; con token, el usuario del rol pedido. */
class AuthDePrueba implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (!req.headers.authorization) {
      throw new UnauthorizedException('Sin token o token inválido');
    }
    const rol = req.headers['x-rol'] as RoleType;
    req.user = { user_id: USUARIO, role: rol } as AuthenticatedUser;
    req.distributorId = rol === RoleType.SUPER_ADMIN ? null : 'dist-a';
    return true;
  }
}

/**
 * Matriz HTTP de los leads de plataforma (v3): 200, 201, 204, 400, 401, 403
 * (un usuario de distribuidora), 404, 409 y 422, con los guards reales de rol y
 * alcance, el pipe de validación y el filtro global. Los servicios se simulan:
 * su lógica se prueba aparte; acá, el código HTTP, el `code` y lo que les llega.
 */
describe('Leads de plataforma: matriz HTTP (v3)', () => {
  let app: INestApplication<Server>;
  const consultas = {
    listar: jest.fn(),
    ficha: jest.fn(),
    historial: jest.fn(),
    borradorDeAlta: jest.fn(),
    responsables: jest.fn(),
  };
  const comandos = {
    crear: jest.fn(),
    actualizar: jest.fn(),
    cambiarEstado: jest.fn(),
    agregarNota: jest.fn(),
    darDeBaja: jest.fn(),
  };
  const exportes = { preparar: jest.fn() };

  beforeAll(async () => {
    const modulo = await Test.createTestingModule({
      controllers: [LeadPlatformController],
      providers: [
        { provide: LeadQueriesService, useValue: consultas },
        { provide: LeadCommandsService, useValue: comandos },
        { provide: LeadExportService, useValue: exportes },
        Reflector,
        { provide: APP_GUARD, useClass: AuthDePrueba },
        { provide: APP_GUARD, useClass: RolesGuard },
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
    consultas.listar.mockReset().mockResolvedValue({
      items: [],
      total: 0,
      counts: {},
    });
    consultas.ficha.mockReset().mockResolvedValue({ leadId: LEAD });
    consultas.historial.mockReset().mockResolvedValue({ items: [], total: 0 });
    consultas.borradorDeAlta.mockReset().mockResolvedValue({ leadId: LEAD });
    consultas.responsables
      .mockReset()
      .mockResolvedValue([
        { userId: USUARIO, fullName: 'Ana', email: 'ana@orix.com' },
      ]);
    comandos.crear.mockReset().mockResolvedValue(LEAD);
    comandos.actualizar.mockReset().mockResolvedValue(undefined);
    comandos.cambiarEstado.mockReset().mockResolvedValue(undefined);
    comandos.agregarNota.mockReset().mockResolvedValue({
      eventId: 'e1',
      type: 'note',
      fromStatus: null,
      toStatus: null,
      note: 'Hola',
      payload: null,
      actor: null,
      createdAt: new Date('2026-12-05T00:00:00Z'),
    });
    comandos.darDeBaja.mockReset().mockResolvedValue(undefined);
    exportes.preparar.mockReset().mockResolvedValue({
      nombreDeArchivo: 'leads-2026-12-05.csv',
      tipoDeContenido: 'text/csv; charset=utf-8',
      total: 2,
      cuerpo: Readable.from(['﻿Alta;Estado\n']),
    });
  });

  const llamar = (
    metodo: 'get' | 'post' | 'patch' | 'delete',
    ruta: string,
    rol: RoleType | null = RoleType.SUPER_ADMIN,
  ) => {
    let r = request(app.getHttpServer())[metodo](
      `/api/v3/platform/leads${ruta}`,
    );
    if (rol) r = r.set('Authorization', 'Bearer t').set('X-Rol', rol);
    return r;
  };

  describe('acceso', () => {
    const rutas: Array<['get' | 'post' | 'patch' | 'delete', string]> = [
      ['get', ''],
      ['get', '/export'],
      ['get', '/assignees'],
      ['post', ''],
      ['get', `/${LEAD}`],
      ['get', `/${LEAD}/events`],
      ['patch', `/${LEAD}`],
      ['post', `/${LEAD}/status`],
      ['post', `/${LEAD}/notes`],
      ['get', `/${LEAD}/onboarding-draft`],
      ['delete', `/${LEAD}`],
    ];

    it.each(rutas)('%s %s sin token responde 401', async (metodo, ruta) => {
      const r = await llamar(metodo, ruta, null);
      expect(r.status).toBe(401);
    });

    it.each(rutas)(
      '%s %s con un usuario de distribuidora (admin) responde 403',
      async (metodo, ruta) => {
        const r = await llamar(metodo, ruta, RoleType.ADMIN).send({});
        expect(r.status).toBe(403);
      },
    );

    it.each([RoleType.CUSTOMER, RoleType.DELIVERY])(
      'un %s tampoco entra (403) y no llega al servicio',
      async (rol) => {
        const r = await llamar('get', '', rol);
        expect(r.status).toBe(403);
        expect(consultas.listar).not.toHaveBeenCalled();
      },
    );

    it('la v1 y la v2 no existen para los leads', async () => {
      for (const version of ['v1', 'v2']) {
        const r = await request(app.getHttpServer())
          .get(`/api/${version}/platform/leads`)
          .set('Authorization', 'Bearer t')
          .set('X-Rol', RoleType.SUPER_ADMIN);
        expect(r.status).toBe(404);
      }
    });
  });

  describe('listado', () => {
    it('200 con los filtros ya interpretados', async () => {
      const r = await llamar(
        'get',
        '?status=new,contacted&source=manual&assignedTo=me&q=laura&from=2026-12-01&limit=5&offset=10',
      );
      expect(r.status).toBe(200);
      expect(consultas.listar).toHaveBeenCalledWith(
        expect.objectContaining({
          status: ['new', 'contacted'],
          source: ['manual'],
          assignedTo: 'me',
          q: 'laura',
          from: '2026-12-01',
          limit: 5,
          offset: 10,
        }),
        USUARIO,
      );
    });

    it.each([
      '?status=nuevo',
      '?source=fax',
      '?assignedTo=cualquiera',
      '?from=ayer',
      '?limit=1000',
      '?offset=-1',
      '?sinSentido=1',
    ])('%s responde 400', async (consulta) => {
      const r = await llamar('get', consulta);
      expect(r.status).toBe(400);
      expect(consultas.listar).not.toHaveBeenCalled();
    });
  });

  describe('responsables', () => {
    it('200 con la lista; /assignees no se confunde con un id', async () => {
      const r = await llamar('get', '/assignees');
      expect(r.status).toBe(200);
      expect(r.body).toEqual([
        { userId: USUARIO, fullName: 'Ana', email: 'ana@orix.com' },
      ]);
      expect(consultas.ficha).not.toHaveBeenCalled();
    });
  });

  describe('export', () => {
    it('200 con el archivo, el total y sin caché; /export no se confunde con un id', async () => {
      const r = await llamar('get', '/export?format=csv&status=new');
      expect(r.status).toBe(200);
      expect(r.headers['content-type']).toContain('text/csv');
      expect(r.headers['content-disposition']).toBe(
        'attachment; filename="leads-2026-12-05.csv"',
      );
      expect(r.headers['x-total-count']).toBe('2');
      expect(r.headers['cache-control']).toBe('no-store');
      expect(r.text).toContain('Alta;Estado');
      expect(exportes.preparar).toHaveBeenCalledWith(
        { status: ['new'] },
        'csv',
        USUARIO,
        expect.any(AbortSignal),
      );
    });

    it('un formato que no existe responde 400', async () => {
      const r = await llamar('get', '/export?format=pdf');
      expect(r.status).toBe(400);
    });

    it('el tope de filas del servicio llega como 400', async () => {
      exportes.preparar.mockRejectedValue(
        conCodigo(UnprocessableEntityException, 400, 'Demasiadas filas', 'X'),
      );
      const r = await llamar('get', '/export');
      expect(r.status).toBeGreaterThanOrEqual(400);
    });
  });

  describe('ficha e historial', () => {
    it('200 con la ficha', async () => {
      const r = await llamar('get', `/${LEAD}`);
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ leadId: LEAD });
    });

    it('un id que no es UUID responde 400 INVALID_ID', async () => {
      const r = await llamar('get', '/123');
      expect(r.status).toBe(400);
      expect(r.body).toMatchObject({ code: 'INVALID_ID' });
    });

    it('un lead inexistente responde 404 con su code', async () => {
      consultas.ficha.mockRejectedValue(
        conCodigo(
          NotFoundException,
          404,
          'No existe ese lead',
          'LEAD_NOT_FOUND',
        ),
      );
      const r = await llamar('get', `/${LEAD}`);
      expect(r.status).toBe(404);
      expect(r.body).toMatchObject({ code: 'LEAD_NOT_FOUND' });
    });

    it('el historial acepta paginación y rechaza la que está fuera de rango', async () => {
      expect(
        (await llamar('get', `/${LEAD}/events?limit=10&offset=5`)).status,
      ).toBe(200);
      expect(consultas.historial).toHaveBeenCalledWith(LEAD, {
        limit: 10,
        offset: 5,
      });
      expect((await llamar('get', `/${LEAD}/events?limit=0`)).status).toBe(400);
    });
  });

  describe('alta manual', () => {
    it('201 con la ficha y el actor', async () => {
      const r = await llamar('post', '').send({
        contactName: 'Laura',
        email: ' Laura@A.com ',
        phone: '341 555 1212',
        source: 'whatsapp',
      });
      expect(r.status).toBe(201);
      expect(comandos.crear).toHaveBeenCalledWith(
        expect.objectContaining({
          contactName: 'Laura',
          email: 'laura@a.com',
          phone: '+5493415551212',
          source: 'whatsapp',
        }),
        USUARIO,
      );
    });

    it.each([
      ['sin nombre', { email: 'a@b.com' }],
      ['con un correo inválido', { contactName: 'L', email: 'x' }],
      ['con un teléfono inválido', { contactName: 'L', phone: '12' }],
      [
        'con un origen que no corresponde',
        { contactName: 'L', email: 'a@b.com', source: 'landing_form' },
      ],
      [
        'con choferes fuera de rango',
        { contactName: 'L', email: 'a@b.com', driversCount: 99999 },
      ],
      [
        'con un campo de más',
        { contactName: 'L', email: 'a@b.com', status: 'won' },
      ],
    ])('%s responde 400', async (_, cuerpo) => {
      const r = await llamar('post', '').send(cuerpo);
      expect(r.status).toBe(400);
      expect(comandos.crear).not.toHaveBeenCalled();
    });
  });

  describe('edición', () => {
    it('200 con la ficha actualizada', async () => {
      const r = await llamar('patch', `/${LEAD}`).send({
        city: 'Posadas',
        phone: null,
      });
      expect(r.status).toBe(200);
      expect(comandos.actualizar).toHaveBeenCalledWith(
        LEAD,
        { city: 'Posadas', phone: null },
        USUARIO,
      );
    });

    it('no admite cambiar el estado por acá (400)', async () => {
      const r = await llamar('patch', `/${LEAD}`).send({ status: 'won' });
      expect(r.status).toBe(400);
    });

    it('un lead cerrado responde 409 con su code', async () => {
      comandos.actualizar.mockRejectedValue(
        conCodigo(
          ConflictException,
          409,
          'Sólo admite notas',
          'LEAD_CLOSED_FOR_EDITING',
        ),
      );
      const r = await llamar('patch', `/${LEAD}`).send({ city: 'X' });
      expect(r.status).toBe(409);
      expect(r.body).toMatchObject({ code: 'LEAD_CLOSED_FOR_EDITING' });
    });
  });

  describe('estado', () => {
    it('200 con la ficha', async () => {
      const r = await llamar('post', `/${LEAD}/status`).send({
        status: LeadStatus.CONTACTED,
        note: 'Lo llamé',
      });
      expect(r.status).toBe(200);
      expect(comandos.cambiarEstado).toHaveBeenCalledWith(
        LEAD,
        { status: 'contacted', note: 'Lo llamé' },
        USUARIO,
      );
    });

    it.each([
      {},
      { status: 'archivado' },
      { status: 'new', discardReason: 'aburrimiento' },
    ])('el cuerpo %j responde 400', async (cuerpo) => {
      const r = await llamar('post', `/${LEAD}/status`).send(cuerpo);
      expect(r.status).toBe(400);
    });

    it.each([
      [409, ConflictException, 'LEAD_STATUS_TRANSITION_INVALID'],
      [409, ConflictException, 'LEAD_CUSTOMER_NOT_MANUAL'],
      [422, UnprocessableEntityException, 'LEAD_DISCARD_REASON_REQUIRED'],
      [404, NotFoundException, 'LEAD_NOT_FOUND'],
    ])('%i del servicio llega con el code %s', async (estado, Clase, code) => {
      comandos.cambiarEstado.mockRejectedValue(
        conCodigo(Clase as never, estado, 'Texto', code),
      );
      const r = await llamar('post', `/${LEAD}/status`).send({ status: 'won' });
      expect(r.status).toBe(estado);
      expect(r.body).toMatchObject({ code });
    });
  });

  describe('notas, borrador y baja', () => {
    it('la nota responde 201 con el evento', async () => {
      const r = await llamar('post', `/${LEAD}/notes`).send({ note: ' Hola ' });
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({
        eventId: 'e1',
        type: 'note',
        note: 'Hola',
      });
      expect(comandos.agregarNota).toHaveBeenCalledWith(
        LEAD,
        { note: 'Hola' },
        USUARIO,
      );
    });

    it.each([{}, { note: '' }, { note: 'x'.repeat(2001) }])(
      'una nota inválida responde 400',
      async (cuerpo) => {
        expect(
          (await llamar('post', `/${LEAD}/notes`).send(cuerpo)).status,
        ).toBe(400);
      },
    );

    it('el borrador de alta responde 200', async () => {
      const r = await llamar('get', `/${LEAD}/onboarding-draft`);
      expect(r.status).toBe(200);
    });

    it('el borrador de un lead cliente responde 409', async () => {
      consultas.borradorDeAlta.mockRejectedValue(
        conCodigo(
          ConflictException,
          409,
          'Ya es cliente',
          'LEAD_NOT_CONVERTIBLE',
        ),
      );
      const r = await llamar('get', `/${LEAD}/onboarding-draft`);
      expect(r.status).toBe(409);
      expect(r.body).toMatchObject({ code: 'LEAD_NOT_CONVERTIBLE' });
    });

    it('la baja responde 204 sin cuerpo', async () => {
      const r = await llamar('delete', `/${LEAD}`);
      expect(r.status).toBe(204);
      expect(comandos.darDeBaja).toHaveBeenCalledWith(LEAD);
    });

    it('la baja de un cliente responde 409', async () => {
      comandos.darDeBaja.mockRejectedValue(
        conCodigo(ConflictException, 409, 'Es cliente', 'LEAD_IS_CUSTOMER'),
      );
      const r = await llamar('delete', `/${LEAD}`);
      expect(r.status).toBe(409);
      expect(r.body).toMatchObject({ code: 'LEAD_IS_CUSTOMER' });
    });
  });
});
