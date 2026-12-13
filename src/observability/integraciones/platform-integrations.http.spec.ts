import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  VERSION_NEUTRAL,
  VersioningType,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import type { Server } from 'http';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { RoleType } from '../../common/constants/role-type.enum';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { GlobalExceptionFilter } from '../../common/filters/global-exception.filter';
import { RolesGuard } from '../../common/guards/roles.guard';
import { crearValidationPipe } from '../../common/validation/validation-pipe';
import { RedisService } from '../../redis/redis.service';
import { S3Service } from '../../s3/s3.service';
import { IntegracionesConfiguradas } from './configuracion-de-integraciones';
import { ConsultasDeIntegraciones } from './consultas-de-integraciones';
import { IntegracionObservada } from './integracion-observada';
import { INTEGRACIONES, SIN_EMPRESA } from './integraciones';
import {
  PlatformCompanyIntegrationsController,
  PlatformIntegrationsController,
} from './platform-integrations.controller';
import { SondeoDeIntegraciones } from './sondeo/sondeo-de-integraciones';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const NADIE = '99999999-9999-4999-8999-999999999999';
const BASE = '/api/v3/platform/system/integrations';

/** Lo que hace el `AuthGuard` real: sin token, 401; con token, el usuario del rol pedido. */
class AuthDePrueba implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (!req.headers.authorization) {
      throw new UnauthorizedException('Sin token o token inválido');
    }
    const rol = req.headers['x-rol'] as RoleType;
    req.user = { user_id: 'super-1', role: rol } as AuthenticatedUser;
    req.distributorId = rol === RoleType.SUPER_ADMIN ? null : A;
    return true;
  }
}

interface Evento {
  event_id: string;
  integration: string;
  operation: string;
  kind: string;
  outcome: string;
  distributor_id: string | null;
  distributor_name: string | null;
  linked: boolean;
  created_at: Date;
  error: string | null;
}

const evento = (campos: Partial<Evento>): Evento => ({
  event_id: '00000000-0000-4000-8000-000000000001',
  integration: 'mercadopago',
  operation: 'payment_get',
  kind: 'call_failed',
  outcome: 'error',
  distributor_id: null,
  distributor_name: null,
  linked: true,
  created_at: new Date('2026-12-13T10:00:00Z'),
  error: null,
  ...campos,
});

describe('Endpoints de integraciones (O5): /v3/platform/system/integrations… y /v3/platform/companies/:id/integrations', () => {
  let app: INestApplication<Server>;
  let ventana: Array<Record<string, unknown>>;
  let sondeos: Array<{ integration: string; kind: string }>;
  let eventos: Evento[];
  let consultasHechas: Array<{ sql: string; params: unknown[] }>;
  let configurada: (integracion: string) => boolean;
  let s3: { probe: jest.Mock };
  let cooldown: Set<string>;
  let avisos: unknown[];

  const llamar = (
    metodo: 'get' | 'post',
    ruta: string,
    rol: RoleType | null = RoleType.SUPER_ADMIN,
  ) => {
    const r = request(app.getHttpServer())[metodo](ruta);
    return rol ? r.set('Authorization', 'Bearer x').set('x-rol', rol) : r;
  };

  beforeAll(async () => {
    const db = {
      query: (sql: string, params: unknown[] = []) => {
        consultasHechas.push({ sql, params });
        if (sql.includes('FROM "distributor" WHERE')) {
          return Promise.resolve(
            params[0] === NADIE ? [] : [{ '?column?': 1 }],
          );
        }
        if (sql.includes('SUM("calls" - CASE')) return Promise.resolve(ventana);
        if (sql.includes('"operation" = \'probe\' AND')) {
          return Promise.resolve(sondeos);
        }
        if (sql.includes('MAX("bucket") AS last_ok_at')) {
          return Promise.resolve([]);
        }
        if (
          sql.includes('"kind" = ANY($1)\n') ||
          sql.includes('"created_at", "error"')
        ) {
          return Promise.resolve([]);
        }
        if (sql.includes('FROM "distributor_mercadopago_credentials"')) {
          return Promise.resolve(
            params[0] === A
              ? [{ verified_at: new Date('2026-12-01T00:00:00Z') }]
              : [],
          );
        }
        if (sql.includes(`"kind" = 'webhook_received'`))
          return Promise.resolve([]);
        if (sql.includes(`"kind" = 'credential_rejected'`)) {
          return Promise.resolve(
            eventos.filter(
              (e) =>
                e.kind === 'credential_rejected' &&
                e.distributor_id === params[0],
            ),
          );
        }
        if (
          sql.includes(
            'LEFT JOIN "distributor" d ON d."distributor_id" = e."distributor_id"',
          )
        ) {
          // Eventos de una empresa (`e."distributor_id" = $1`) o la bitácora de una integración.
          if (sql.includes('e."distributor_id" = $1')) {
            return Promise.resolve(
              eventos.filter((e) => e.distributor_id === params[0]),
            );
          }
          return Promise.resolve(eventos);
        }
        if (sql.includes('COUNT(*)::int AS total')) {
          return Promise.resolve([{ total: eventos.length }]);
        }
        if (sql.includes('"distributor_key" = $1')) return Promise.resolve([]);
        return Promise.resolve([]);
      },
    } as unknown as DataSource;
    const redis = {
      setIfAbsent: (clave: string) => {
        if (cooldown.has(clave)) return Promise.resolve(false);
        cooldown.add(clave);
        return Promise.resolve(true);
      },
      incrWithExpire: () => Promise.resolve(1),
      get: () => Promise.resolve(null),
      del: () => Promise.resolve(),
      setexSiNoExiste: () => Promise.resolve(true),
      ping: () => Promise.resolve(true),
    };
    const modulo = await Test.createTestingModule({
      controllers: [
        PlatformIntegrationsController,
        PlatformCompanyIntegrationsController,
      ],
      providers: [
        ConsultasDeIntegraciones,
        SondeoDeIntegraciones,
        { provide: DataSource, useValue: db },
        {
          provide: IntegracionObservada,
          useValue: {
            volcar: () => Promise.resolve(),
            observar: (
              _i: string,
              _o: string,
              _d: null,
              fn: () => Promise<unknown>,
            ) => fn(),
            registrarEvento: jest.fn(),
          },
        },
        {
          provide: IntegracionesConfiguradas,
          useValue: {
            estaConfigurada: (i: string) => Promise.resolve(configurada(i)),
            buscar: (token: unknown) => (token === S3Service ? s3 : null),
          },
        },
        { provide: RedisService, useValue: redis },
        {
          provide: EventEmitter2,
          useValue: { emit: (_n: string, e: unknown) => avisos.push(e) },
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

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    ventana = [];
    sondeos = [];
    eventos = [];
    consultasHechas = [];
    configurada = () => true;
    s3 = { probe: jest.fn().mockResolvedValue(undefined) };
    cooldown = new Set();
    avisos = [];
  });

  const todasLasRutas: Array<['get' | 'post', string]> = [
    ['get', BASE],
    ['get', `${BASE}/osrm`],
    ['get', `${BASE}/osrm/events`],
    ['post', `${BASE}/s3/probe`],
    ['get', `/api/v3/platform/companies/${A}/integrations`],
  ];

  describe('seguridad: sólo el super admin, sin ruta v1 ni v2', () => {
    it.each(todasLasRutas)('%s %s → 401 sin token', async (metodo, ruta) => {
      await llamar(metodo, ruta, null).expect(401);
    });

    it.each(todasLasRutas)(
      '%s %s → 403 para el administrador de una empresa',
      async (metodo, ruta) => {
        await llamar(metodo, ruta, RoleType.ADMIN).expect(403);
      },
    );

    it.each([
      '/api/v2/platform/system/integrations',
      '/api/platform/system/integrations',
    ])('%s no existe: todo lo nuevo va en la v3', async (ruta) => {
      await llamar('get', ruta).expect(404);
    });
  });

  describe('GET /v3/platform/system/integrations', () => {
    it('200 con una fila por servicio, con su estado y sin sondeo propio donde no lo hay', async () => {
      const r = await llamar('get', BASE).expect(200);
      const items = (r.body as { items: Array<Record<string, unknown>> }).items;
      expect(items.map((i) => i.integration)).toEqual([...INTEGRACIONES]);
      expect(items.find((i) => i.integration === 's3')).toMatchObject({
        label: 'Archivos (Amazon S3)',
        probeable: true,
        state: 'unknown',
        calls15m: 0,
      });
      expect(items.find((i) => i.integration === 'mercadopago')).toMatchObject({
        probeable: false,
      });
    });

    it('sin configuración, not_configured', async () => {
      configurada = (i) => i !== 'resend';
      const r = await llamar('get', BASE).expect(200);
      const resend = (
        r.body as { items: Array<Record<string, unknown>> }
      ).items.find((i) => i.integration === 'resend');
      expect(resend).toMatchObject({ state: 'not_configured' });
    });

    it('con OSRM apagado el armado sigue en línea recta: degraded con fallbacks15m > 0', async () => {
      ventana = [
        {
          integration: 'osrm',
          calls: 20,
          total: 20,
          fails: 0,
          fallbacks: 20,
          l1: 0,
          l2: 20,
          l3: 0,
          l4: 0,
          l5: 0,
          max_ms: 250,
          companies_with_errors: 0,
        },
      ];
      const r = await llamar('get', BASE).expect(200);
      const osrm = (
        r.body as { items: Array<Record<string, unknown>> }
      ).items.find((i) => i.integration === 'osrm');
      expect(osrm).toMatchObject({
        state: 'degraded',
        fallbacks15m: 20,
        errorRate15m: 0,
        p95Ms15m: 300,
      });
      // Con la URL restituida (sin fallbacks en la ventana) vuelve a ok sola.
      ventana = [{ ...ventana[0], fallbacks: 0 }];
      const despues = await llamar('get', BASE).expect(200);
      expect(
        (despues.body as { items: Array<Record<string, unknown>> }).items.find(
          (i) => i.integration === 'osrm',
        ),
      ).toMatchObject({ state: 'ok', fallbacks15m: 0 });
    });

    it('el último sondeo fallido baja la integración a down; uno recuperado no', async () => {
      sondeos = [{ integration: 's3', kind: 'probe_failed' }];
      const r = await llamar('get', BASE).expect(200);
      const de = (body: unknown, i: string) =>
        (body as { items: Array<Record<string, unknown>> }).items.find(
          (x) => x.integration === i,
        );
      expect(de(r.body, 's3')).toMatchObject({ state: 'down' });
      sondeos = [{ integration: 's3', kind: 'probe_recovered' }];
      expect(
        de((await llamar('get', BASE).expect(200)).body, 's3'),
      ).toMatchObject({
        state: 'ok',
      });
    });

    it('la credencial rechazada de UNA empresa no entra en la tasa global (se resta de las llamadas)', async () => {
      await llamar('get', BASE).expect(200);
      const sql = consultasHechas.find((c) =>
        c.sql.includes('SUM("calls" - CASE'),
      );
      expect(sql?.params[1]).toBe(SIN_EMPRESA);
      expect(sql?.sql).toContain(
        `"calls" - CASE WHEN "distributor_key" <> $2 THEN "rejected" ELSE 0 END`,
      );
      expect(sql?.sql).toContain(
        `"errors" + "timeouts" + CASE WHEN "distributor_key" = $2 THEN "rejected" ELSE 0 END`,
      );
    });
  });

  describe('GET /v3/platform/system/integrations/:integration', () => {
    it('200 con la serie por hora (24 h por omisión)', async () => {
      const r = await llamar('get', `${BASE}/osrm`).expect(200);
      expect(r.body).toMatchObject({
        integration: 'osrm',
        granularity: 'hour',
        series: [],
        byCompany: [],
      });
    });

    it('por día si el rango pasa de 7 días', async () => {
      const r = await llamar(
        'get',
        `${BASE}/osrm?from=2026-12-01T00:00:00Z&to=2026-12-13T00:00:00Z`,
      ).expect(200);
      expect((r.body as { granularity: string }).granularity).toBe('day');
    });

    it('Mercado Pago trae el desglose por empresa; con distributorId filtra', async () => {
      await llamar('get', `${BASE}/mercadopago?distributorId=${A}`).expect(200);
      const porEmpresa = consultasHechas.filter((c) =>
        c.sql.includes(
          'LEFT JOIN "distributor" d ON d."distributor_id" = m."distributor_key"',
        ),
      );
      expect(porEmpresa).toHaveLength(1);
      expect(porEmpresa[0].params[3]).toBe(A);
      expect(porEmpresa[0].sql).toContain('m."distributor_key" = $4');
    });

    it.each([
      ['`from` que no es una fecha', `${BASE}/osrm?from=ayer`],
      ['`to` que no es una fecha', `${BASE}/osrm?to=x`],
      ['`distributorId` que no es un UUID', `${BASE}/osrm?distributorId=1`],
    ])('400: %s', async (_caso, ruta) => {
      await llamar('get', ruta).expect(400);
    });

    it.each([
      ['servicio que no existe', `${BASE}/paypal`, 'INTEGRATION_UNKNOWN'],
      [
        'rango al revés',
        `${BASE}/osrm?from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z`,
        'INVALID_RANGE',
      ],
      [
        'rango de más de 31 días',
        `${BASE}/osrm?from=2026-10-01T00:00:00Z&to=2026-12-01T00:00:00Z`,
        'INVALID_RANGE',
      ],
    ])('400 con su código: %s', async (_caso, ruta, codigo) => {
      const r = await llamar('get', ruta).expect(400);
      expect(r.body).toMatchObject({ code: codigo });
    });
  });

  describe('GET /v3/platform/system/integrations/:integration/events', () => {
    it('200 con la bitácora, el total y la paginación', async () => {
      eventos = [
        evento({
          kind: 'webhook_received',
          outcome: 'invalid_signature',
          linked: false,
          operation: 'webhook_in',
        }),
      ];
      const r = await llamar('get', `${BASE}/mercadopago/events`).expect(200);
      expect(r.body).toMatchObject({
        total: 1,
        limit: 50,
        offset: 0,
        items: [
          {
            kind: 'webhook_received',
            outcome: 'invalid_signature',
            linked: false,
            distributorId: null,
          },
        ],
      });
    });

    it('pasa los filtros a la consulta como parámetros, no como texto', async () => {
      await llamar(
        'get',
        `${BASE}/mercadopago/events?outcome=invalid_signature&linked=false&distributorId=${A}&limit=10&offset=20`,
      ).expect(200);
      const lista = consultasHechas.find((c) =>
        c.sql.includes('ORDER BY e."created_at" DESC'),
      );
      expect(lista?.params.slice(3)).toEqual(['invalid_signature', A, false]);
      expect(lista?.sql).toContain('LIMIT 10 OFFSET 20');
      expect(lista?.sql).not.toContain(A);
    });

    it.each([
      ['servicio que no existe', `${BASE}/paypal/events`],
      ['`outcome` fuera de la lista', `${BASE}/s3/events?outcome=roto`],
      ['`linked` que no es booleano', `${BASE}/s3/events?linked=quizas`],
      ['`limit` en 0', `${BASE}/s3/events?limit=0`],
      ['`limit` en 101', `${BASE}/s3/events?limit=101`],
      ['`offset` negativo', `${BASE}/s3/events?offset=-1`],
      [
        '`distributorId` que no es un UUID',
        `${BASE}/s3/events?distributorId=x`,
      ],
      ['`from` que no es una fecha', `${BASE}/s3/events?from=ayer`],
      [
        'rango al revés',
        `${BASE}/s3/events?from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z`,
      ],
    ])('400: %s', async (_caso, ruta) => {
      await llamar('get', ruta).expect(400);
    });
  });

  describe('POST /v3/platform/system/integrations/:integration/probe', () => {
    it('200 con el resultado del sondeo y el estado resultante', async () => {
      const r = await llamar('post', `${BASE}/s3/probe`).expect(200);
      expect(r.body).toMatchObject({
        integration: 's3',
        ok: true,
        configured: true,
        error: null,
        state: 'unknown',
      });
      expect(s3.probe).toHaveBeenCalledTimes(1);
    });

    it('200 con ok: false y el error saneado si el servicio falla', async () => {
      s3.probe.mockRejectedValue(
        new Error('HTTP 503 access_token=APP_USR-secreto'),
      );
      const r = await llamar('post', `${BASE}/s3/probe`).expect(200);
      expect(r.body).toMatchObject({ ok: false, configured: true });
      expect(JSON.stringify(r.body)).not.toContain('APP_USR-secreto');
    });

    it('200 con configured: false si falta la configuración, sin llamar a nadie', async () => {
      configurada = () => false;
      const r = await llamar('post', `${BASE}/s3/probe`).expect(200);
      expect(r.body).toMatchObject({
        ok: false,
        configured: false,
        state: 'not_configured',
        durationMs: null,
      });
      expect(s3.probe).not.toHaveBeenCalled();
    });

    it.each(['mercadopago', 'firebase_auth', 'fcm', 'document_reader'])(
      '400 INTEGRATION_NOT_PROBEABLE para %s (sólo pasiva)',
      async (integracion) => {
        const r = await llamar('post', `${BASE}/${integracion}/probe`).expect(
          400,
        );
        expect(r.body).toMatchObject({ code: 'INTEGRATION_NOT_PROBEABLE' });
        expect(s3.probe).not.toHaveBeenCalled();
      },
    );

    it('400 INTEGRATION_UNKNOWN para un servicio que no existe', async () => {
      const r = await llamar('post', `${BASE}/paypal/probe`).expect(400);
      expect(r.body).toMatchObject({ code: 'INTEGRATION_UNKNOWN' });
    });

    it('429 INTEGRATION_PROBE_COOLDOWN al repetirlo antes de un minuto, sin sondear de nuevo; otro servicio sí', async () => {
      await llamar('post', `${BASE}/s3/probe`).expect(200);
      const r = await llamar('post', `${BASE}/s3/probe`).expect(429);
      expect(r.body).toMatchObject({ code: 'INTEGRATION_PROBE_COOLDOWN' });
      expect(s3.probe).toHaveBeenCalledTimes(1);
      await llamar('post', `${BASE}/postgres/probe`).expect(200);
    });

    it('un pedido no sondeable no gasta el enfriamiento', async () => {
      await llamar('post', `${BASE}/mercadopago/probe`).expect(400);
      await llamar('post', `${BASE}/mercadopago/probe`).expect(400);
      expect(cooldown.size).toBe(0);
    });
  });

  describe('GET /v3/platform/companies/:id/integrations', () => {
    it('200: la cuenta propia de Mercado Pago, sin credenciales', async () => {
      const r = await llamar(
        'get',
        `/api/v3/platform/companies/${A}/integrations`,
      ).expect(200);
      expect(r.body).toMatchObject({
        distributorId: A,
        mercadopago: {
          configured: true,
          credentialStatus: 'ok',
          verifiedAt: '2026-12-01T00:00:00.000Z',
          recentErrors: [],
        },
        usage: [],
      });
      expect(JSON.stringify(r.body)).not.toMatch(/token|secret|encrypted|key/i);
      const sql = consultasHechas.map((c) => c.sql).join('\n');
      expect(sql).not.toContain('access_token_encrypted');
      expect(sql).not.toContain('webhook_secret_encrypted');
    });

    it('una empresa sin cuenta propia figura como not_configured', async () => {
      const r = await llamar(
        'get',
        `/api/v3/platform/companies/${B}/integrations`,
      ).expect(200);
      expect(r.body).toMatchObject({
        mercadopago: { configured: false, credentialStatus: 'not_configured' },
      });
    });

    it('la credencial de A rechazada figura sólo en A: ni el estado global ni B la ven', async () => {
      eventos = [
        evento({
          kind: 'credential_rejected',
          distributor_id: A,
          error: 'HTTP 401',
        }),
      ];
      const deA = await llamar(
        'get',
        `/api/v3/platform/companies/${A}/integrations`,
      ).expect(200);
      expect(deA.body).toMatchObject({
        mercadopago: {
          credentialStatus: 'rejected',
          recentErrors: [{ kind: 'credential_rejected', distributorId: A }],
        },
      });
      const deB = await llamar(
        'get',
        `/api/v3/platform/companies/${B}/integrations`,
      ).expect(200);
      expect(deB.body).toMatchObject({
        mercadopago: { credentialStatus: 'not_configured', recentErrors: [] },
      });
      expect(JSON.stringify(deB.body)).not.toContain(A);
      const global = await llamar('get', BASE).expect(200);
      expect(
        (global.body as { items: Array<Record<string, unknown>> }).items.find(
          (i) => i.integration === 'mercadopago',
        ),
      ).toMatchObject({ state: 'unknown' });
    });

    it('todas las consultas por empresa llevan SU id', async () => {
      await llamar(
        'get',
        `/api/v3/platform/companies/${B}/integrations`,
      ).expect(200);
      const propias = consultasHechas.filter((c) =>
        c.sql.includes('integration_'),
      );
      expect(propias.length).toBeGreaterThan(0);
      for (const c of propias) expect(c.params[0]).toBe(B);
    });

    it('400 si el identificador no es un UUID', async () => {
      await llamar('get', '/api/v3/platform/companies/abc/integrations').expect(
        400,
      );
    });

    it('404 COMPANY_NOT_FOUND si la empresa no existe o está dada de baja', async () => {
      const r = await llamar(
        'get',
        `/api/v3/platform/companies/${NADIE}/integrations`,
      ).expect(404);
      expect(r.body).toMatchObject({ code: 'COMPANY_NOT_FOUND' });
    });
  });
});
