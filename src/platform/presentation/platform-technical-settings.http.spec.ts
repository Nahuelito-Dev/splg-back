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
import { RoleType } from '../../common/constants/role-type.enum';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { GlobalExceptionFilter } from '../../common/filters/global-exception.filter';
import { RolesGuard } from '../../common/guards/roles.guard';
import { crearValidationPipe } from '../../common/validation/validation-pipe';
import { DistributorService } from '../../distributor/distributor.service';
import {
  AJUSTES_TECNICOS,
  valorDeAjusteValido,
} from '../../distributor/technical-settings/technical-settings';
import {
  TechnicalSettingsService,
  type CambioDeAjuste,
} from '../../distributor/technical-settings/technical-settings.service';
import { PlatformTechnicalSettingsService } from '../application/platform-technical-settings.service';
import { PlatformTechnicalSettingsController } from './platform-technical-settings.controller';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const NADIE = '33333333-3333-4333-8333-333333333333';
const NOMBRES: Record<string, string> = { [A]: 'Gas A', [B]: 'Gas B' };
const RETRY = 'scheduled_tasks.dispatchRetrySeconds';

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

type Ajuste = {
  key: string;
  globalValue: number | null;
  globalChange: { reason: string; updatedByName: string | null } | null;
  exceptions: Array<{
    distributorId: string;
    distributorName: string;
    value: number;
  }>;
};

describe('Ajustes técnicos: /v3/platform/technical-settings', () => {
  let app: INestApplication<Server>;
  let filas: Map<string, CambioDeAjuste>;

  beforeAll(async () => {
    const real = new TechnicalSettingsService(
      {
        manager: {
          transaction: (fn: (m: unknown) => Promise<void>) =>
            fn({
              query: (
                _sql: string,
                [key, distributorId, value, reason, actorUserId]: [
                  string,
                  string | null,
                  number | null,
                  string,
                  string,
                ],
              ) => {
                filas.set(`${key}|${distributorId}`, {
                  key,
                  distributorId,
                  value,
                  reason,
                  actorUserId,
                });
                return Promise.resolve();
              },
            }),
        },
      } as never,
      { incr: () => Promise.resolve(1) } as never,
    );
    real.fijados = (key?: string) =>
      Promise.resolve(
        [...filas.values()]
          .filter((f) => !key || f.key === key)
          .map((f) => ({
            settingKey: f.key,
            distributorId: f.distributorId,
            value: f.value,
            reason: f.reason,
            updatedAt: new Date('2026-12-12T10:00:00Z'),
            updatedBy: { fullName: 'Ana' },
            distributor: f.distributorId
              ? { name: NOMBRES[f.distributorId] }
              : null,
          })) as never,
      );
    const modulo = await Test.createTestingModule({
      controllers: [PlatformTechnicalSettingsController],
      providers: [
        PlatformTechnicalSettingsService,
        { provide: TechnicalSettingsService, useValue: real },
        {
          provide: DistributorService,
          useValue: {
            findOne: (id: string) =>
              NOMBRES[id]
                ? Promise.resolve({ distributorId: id })
                : Promise.reject(new NotFoundException('La empresa no existe')),
          },
        },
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
    filas = new Map();
  });

  const BASE = '/api/v3/platform/technical-settings';
  const pedir = (
    metodo: 'get' | 'put',
    ruta = '',
    rol: RoleType | null = RoleType.SUPER_ADMIN,
  ) => {
    const r = request(app.getHttpServer())[metodo](`${BASE}${ruta}`);
    if (rol) r.set('Authorization', 'Bearer x').set('x-rol', rol);
    return r;
  };
  const cuerpo = (value: unknown, reason = 'Hora pico') => ({ value, reason });
  const leer = async (): Promise<Ajuste> => {
    const r = await pedir('get').expect(200);
    return (r.body as { items: Ajuste[] }).items.find((i) => i.key === RETRY)!;
  };

  it('200: lista todos los ajustes con su rango y sin nada fijado', async () => {
    const r = await pedir('get').expect(200);
    const { items } = r.body as { items: Ajuste[] };
    expect(items.map((i) => i.key)).toEqual(AJUSTES_TECNICOS.map((a) => a.key));
    expect(items[0]).toMatchObject({
      min: 15,
      max: 300,
      step: 15,
      defaultValue: 60,
      globalValue: null,
      globalChange: null,
      exceptions: [],
    });
  });

  it('200: fija el general y lo quita con null, dejando quién y por qué', async () => {
    const r = await pedir('put', `/${RETRY}`).send(cuerpo(30)).expect(200);
    expect(r.body).toMatchObject({
      key: RETRY,
      globalValue: 30,
      globalChange: { reason: 'Hora pico', updatedByName: 'Ana' },
    });
    await pedir('put', `/${RETRY}`)
      .send(cuerpo(null, 'Vuelve al de fábrica'))
      .expect(200);
    expect(await leer()).toMatchObject({
      globalValue: null,
      globalChange: { reason: 'Vuelve al de fábrica' },
    });
  });

  it('200 y otra distribuidora: la excepción de A no toca la de B ni el general', async () => {
    await pedir('put', `/${RETRY}/companies/${B}`).send(cuerpo(45)).expect(200);
    await pedir('put', `/${RETRY}/companies/${A}`).send(cuerpo(30)).expect(200);
    const excepcion = (id: string, value: number) =>
      expect.objectContaining({
        distributorId: id,
        distributorName: NOMBRES[id],
        value,
      }) as unknown;
    expect(await leer()).toMatchObject({
      globalValue: null,
      exceptions: [excepcion(B, 45), excepcion(A, 30)],
    });

    await pedir('put', `/${RETRY}/companies/${A}`)
      .send(cuerpo(null))
      .expect(200);
    expect((await leer()).exceptions).toEqual([excepcion(B, 45)]);
  });

  it.each([
    ['sin valor', { reason: 'Hora pico' }],
    ['texto', cuerpo('30')],
    ['decimal', cuerpo(30.5)],
    ['fuera de rango', cuerpo(315)],
    ['no es múltiplo del paso', cuerpo(20)],
    ['sin motivo', { value: 30 }],
    ['motivo corto', cuerpo(30, '  ab  ')],
    ['motivo largo', cuerpo(30, 'a'.repeat(501))],
    ['campo de más', { ...cuerpo(30), paused: true }],
  ])('400 y no escribe: %s', async (_caso, body) => {
    for (const ruta of [`/${RETRY}`, `/${RETRY}/companies/${A}`]) {
      await pedir('put', ruta).send(body).expect(400);
    }
    expect(filas.size).toBe(0);
  });

  it('400: el identificador de la empresa no es un UUID', () =>
    pedir('put', `/${RETRY}/companies/x`).send(cuerpo(30)).expect(400));

  it('404: ajuste desconocido y empresa inexistente', async () => {
    const r = await pedir('put', '/inventado').send(cuerpo(30)).expect(404);
    expect(r.body).toMatchObject({ code: 'TECHNICAL_SETTING_UNKNOWN' });
    await pedir('put', `/${RETRY}/companies/${NADIE}`)
      .send(cuerpo(30))
      .expect(404);
    expect(filas.size).toBe(0);
  });

  it.each([RoleType.ADMIN, RoleType.DELIVERY, RoleType.CUSTOMER])(
    '403: %s no lee ni cambia',
    async (rol) => {
      await pedir('get', '', rol).expect(403);
      await pedir('put', `/${RETRY}`, rol).send(cuerpo(30)).expect(403);
      await pedir('put', `/${RETRY}/companies/${A}`, rol)
        .send(cuerpo(30))
        .expect(403);
      expect(filas.size).toBe(0);
    },
  );

  it('401 sin token', async () => {
    await pedir('get', '', null).expect(401);
    await pedir('put', `/${RETRY}`, null).send(cuerpo(30)).expect(401);
  });

  it('no existe en la v2', () =>
    request(app.getHttpServer())
      .get('/api/v2/platform/technical-settings')
      .set('Authorization', 'Bearer x')
      .set('x-rol', RoleType.SUPER_ADMIN)
      .expect(404));

  it('los topes de la API son los de cada ajuste', () => {
    for (const a of AJUSTES_TECNICOS) {
      expect(valorDeAjusteValido(a, a.max)).toBe(true);
      expect(valorDeAjusteValido(a, a.max + a.step)).toBe(false);
      expect(valorDeAjusteValido(a, a.min - a.step)).toBe(false);
    }
  });
});
