import {
  Controller,
  Get,
  NotFoundException,
  Post,
  VERSION_NEUTRAL,
  VersioningType,
  type INestApplication,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import type { Server } from 'http';
import request from 'supertest';
import { AdminService } from '../../admin/admin.service';
import { PermissionGuard } from '../../admin/guards/permission.guard';
import { StaffPermissionsService } from '../../admin/staff-permissions.service';
import { AuthService } from '../../auth/auth.service';
import { AuthGuard } from '../../auth/guards/jwt-auth.guard';
import { IdentidadDeSesionService } from '../../auth/identidad/identidad-de-sesion.service';
import { CONTROL_DE_SESION_INERTE } from '../../auth/testing/control-de-sesion-inerte';
import { IngresosFallidosService } from '../../auth/sesion/ingresos-fallidos.service';
import { RoleType } from '../../common/constants/role-type.enum';
import { Auth } from '../../common/decorators/auth.decorator';
import { CurrentDistributor } from '../../common/decorators/current-distributor.decorator';
import {
  Public,
  PublicIdentificable,
} from '../../common/decorators/isPublic.decorator';
import { SinControlDeAcceso } from '../../common/decorators/sin-control-de-acceso.decorator';
import { SinDistribuidora } from '../../common/decorators/sin-distribuidora.decorator';
import { EVENTO_EMPRESA_SUSPENDIDA } from '../../common/events/empresa-suspendida.event';
import { GlobalExceptionFilter } from '../../common/filters/global-exception.filter';
import { AlcanceGuard } from '../../common/guards/alcance.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { crearValidationPipe } from '../../common/validation/validation-pipe';
import { VetoDeClientesService } from '../../customer/veto/veto-de-clientes.service';
import { DistributorService } from '../../distributor/distributor.service';
import { FirebaseAuthPort } from '../../firebase/ports/firebase-auth.port';
import { RedisEnMemoria } from '../../process-run/testing/empresas-de-prueba';
import { RedisService } from '../../redis/redis.service';
import { SupportSessionResolver } from '../../support/application/support-session.resolver';
import { User } from '../../users/entities/user.entity';
import { UsersService } from '../../users/users.service';
import { CompanyStatusService } from '../application/company-status.service';
import { CompanyStatusController } from '../company-status.controller';
import { MODULOS_POR_PLAN } from '../modules/catalogo-de-modulos';
import { AccesoDeLaEmpresa } from './acceso-de-la-empresa.service';
import { EstadoDeLaEmpresaGuard } from './estado-de-la-empresa.guard';

/**
 * Empresa suspendida, de punta a punta por HTTP: los guards globales de
 * verdad y en el orden de `AppModule` (`AuthGuard` real sobre un Firebase de
 * prueba, `EstadoDeLaEmpresaGuard`, roles, permisos y modo soporte), el
 * `AccesoDeLaEmpresa` real (con su caché por versión sobre un Redis en memoria)
 * y el `CompanyStatusService` real sobre una base en memoria que entiende sus
 * consultas. Lo que corre contra Postgres se prueba con la API levantada.
 */

const D = '3f1c5a52-6a3e-4d6c-9a0e-2f7b6a1d9c11';
const OTRA = '9b2d4c6e-8f0a-4b1c-9d3e-5f7a9b1c3d5e';
const PROPIA = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const FACT = '7e6d5c4b-3a29-4180-9f8e-7d6c5b4a3928';
const INEXISTENTE = '00000000-0000-4000-8000-000000000000';
const SESION = '11111111-1111-4111-8111-111111111111';

interface Empresa {
  slug: string;
  status: 'active' | 'suspended';
  subscription: string;
  owned: boolean;
  deleted: boolean;
}

interface Fila {
  id: string;
  distributor_id: string;
  previous_status: string;
  new_status: string;
  reason: string;
  actor_user_id: string | null;
  actor_name: string;
  created_at: Date;
}

/** Las empresas y su historial; entiende las consultas de los dos servicios. */
class BaseDeEmpresas {
  empresas = new Map<string, Empresa>();
  historial: Fila[] = [];
  private reloj = Date.parse('2026-11-28T12:00:00Z');

  query = (sql: string, p: unknown[] = []): Promise<unknown[]> => {
    const id = p[0] as string;
    const e = this.empresas.get(id);
    if (sql.includes('FROM "distributor_module"')) return Promise.resolve([]);
    if (sql.includes('AS subscription_status, d."deletedAt"')) {
      return Promise.resolve(
        e
          ? [
              {
                status: e.status,
                subscription_status: e.subscription,
                deleted: e.deleted,
                plan_code: 'full',
                plan_snapshot: {
                  modules: [...MODULOS_POR_PLAN.full],
                  limits: {
                    maxDrivers: null,
                    maxAdmins: null,
                    maxOrdersMonth: null,
                    documentReadingUsdMonth: null,
                  },
                },
              },
            ]
          : [],
      );
    }
    if (sql.includes('FOR UPDATE OF d, s')) {
      return Promise.resolve(
        e && !e.deleted
          ? [{ status: e.subscription, owned_by_platform: e.owned }]
          : [],
      );
    }
    if (sql.includes('FROM "user"')) {
      return Promise.resolve([{ full_name: 'Super Plataforma' }]);
    }
    if (sql.startsWith('UPDATE "distributor_subscription"')) {
      e!.subscription = p[1] as string;
      return Promise.resolve([]);
    }
    if (sql.startsWith('UPDATE "distributor"')) {
      e!.status = p[1] as Empresa['status'];
      return Promise.resolve([]);
    }
    if (sql.includes('INSERT INTO "company_status_history"')) {
      this.reloj += 60_000;
      const fila: Fila = {
        id: `h-${this.historial.length + 1}`,
        distributor_id: id,
        previous_status: p[1] as string,
        new_status: p[2] as string,
        reason: p[3] as string,
        actor_user_id: p[4] as string,
        actor_name: p[5] as string,
        created_at: new Date(this.reloj),
      };
      this.historial.push(fila);
      return Promise.resolve([fila]);
    }
    if (sql.includes('SELECT "distributor_id" AS id FROM "distributor"')) {
      return Promise.resolve(e && !e.deleted ? [{ id }] : []);
    }
    const deLaEmpresa = this.historial
      .filter((h) => h.distributor_id === id)
      .sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
    if (sql.includes('COUNT(*)')) {
      return Promise.resolve([{ total: String(deLaEmpresa.length) }]);
    }
    if (sql.includes('LIMIT $2 OFFSET $3')) {
      const [limit, offset] = [p[1] as number, p[2] as number];
      return Promise.resolve(deLaEmpresa.slice(offset, offset + limit));
    }
    throw new Error(`consulta no prevista: ${sql}`);
  };

  transaction = <T>(
    fn: (m: { query: BaseDeEmpresas['query'] }) => Promise<T>,
  ) => fn({ query: this.query });
}

@Controller('prueba')
class NucleoDePruebaController {
  @Get('admin')
  @Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
  leer(@CurrentDistributor() d: string | null) {
    return { distributorId: d };
  }

  @Post('admin')
  @Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
  escribir(@CurrentDistributor() d: string | null) {
    return { distributorId: d };
  }

  @Get('chofer')
  @Auth(RoleType.DELIVERY)
  chofer(@CurrentDistributor() d: string | null) {
    return { distributorId: d };
  }

  @Get('cliente')
  @Auth(RoleType.CUSTOMER)
  cliente(@CurrentDistributor() d: string | null) {
    return { distributorId: d };
  }

  @Get('chat')
  @Auth(RoleType.ADMIN)
  @SinControlDeAcceso()
  chat(@CurrentDistributor() d: string | null) {
    return { distributorId: d };
  }

  @Get('cuenta')
  @Auth(RoleType.ADMIN, RoleType.DELIVERY, RoleType.CUSTOMER)
  @SinDistribuidora()
  cuenta() {
    return { ok: true };
  }

  @Get('publica')
  @Public()
  publica() {
    return { ok: true };
  }

  @Get('catalogo')
  @PublicIdentificable()
  catalogo(@CurrentDistributor() d: string | null) {
    return { distributorId: d };
  }
}

/** Una clase entera marcada: vale para todos sus métodos. */
@Controller('prueba-soporte')
@Auth(RoleType.ADMIN)
@SinControlDeAcceso()
class ConsentimientoDePruebaController {
  @Post('approve')
  aprobar(@CurrentDistributor() d: string | null) {
    return { distributorId: d };
  }
}

const usuario = (
  userId: string,
  rol: RoleType,
  datos: Partial<User> = {},
): User =>
  ({
    userId,
    email: `${userId}@splg.com`,
    fullName: `Nombre de ${userId}`,
    firebaseUid: `uid-${userId}`,
    blocked: false,
    role: { roleId: `rol-${rol}`, type: rol, name: rol },
    ...datos,
  }) as unknown as User;

const USUARIOS: User[] = [
  usuario('admin', RoleType.ADMIN, { admins: [{ distributorId: D }] as never }),
  usuario('admin-otra', RoleType.ADMIN, {
    admins: [{ distributorId: OTRA }] as never,
  }),
  usuario('chofer', RoleType.DELIVERY, {
    delivery: { userId: 'chofer', distributorId: D } as never,
  }),
  usuario('cliente', RoleType.CUSTOMER),
  usuario('super', RoleType.SUPER_ADMIN),
];

const ORIGEN: Record<string, string> = {
  chofer: 'driver-app',
  cliente: 'customer-app',
};

let app: INestApplication<Server>;
let base: BaseDeEmpresas;
let redis: RedisEnMemoria;
/** Plan de fallas del INCR de Redis: cada llamada saca uno; `true` = falla. */
let fallasDelIncr: boolean[];
let incrsIntentados: number;
const eventos = { emit: jest.fn() };
const soporte = { vigente: jest.fn() };
const firebase = { verifyIdToken: jest.fn(), revokeRefreshTokens: jest.fn() };
const users = {
  findParaSesion: jest.fn((c: { firebaseUid?: string; email?: string }) =>
    Promise.resolve(
      USUARIOS.find((u) =>
        c.firebaseUid !== undefined
          ? u.firebaseUid === c.firebaseUid
          : u.email === c.email,
      ) ?? null,
    ),
  ),
  vincularFirebaseUid: jest.fn(),
  findOneByEmail: jest.fn(),
};
/** Lo que hace `DistributorService` de verdad: por slug no mira el estado, por uuid sí. */
const distribuidoras = {
  findBySlug: jest.fn((slug: string) => {
    for (const [distributorId, e] of base.empresas) {
      if (e.slug === slug && !e.deleted) {
        return Promise.resolve({ distributorId, status: e.status });
      }
    }
    return Promise.reject(new NotFoundException('no existe'));
  }),
  /** `findOne` de verdad: excluye la baja lógica, no mira el estado. */
  findOne: jest.fn((id: string) => {
    const e = base.empresas.get(id);
    if (!e || e.deleted) {
      return Promise.reject(new NotFoundException('no existe'));
    }
    return Promise.resolve({ distributorId: id, status: e.status });
  }),
  /** El guard ya no lo usa: si lo llamara, el test se entera. */
  assertActive: jest.fn(() => Promise.reject(new Error('no se usa'))),
  empresaPropiaVigente: jest.fn(() => Promise.resolve(null)),
};

beforeAll(async () => {
  const modulo = await Test.createTestingModule({
    controllers: [
      NucleoDePruebaController,
      ConsentimientoDePruebaController,
      CompanyStatusController,
    ],
    providers: [
      {
        provide: AuthService,
        useFactory: () =>
          new AuthService(
            { get: () => undefined } as unknown as ConfigService,
            {} as AdminService,
            users as unknown as UsersService,
            firebase as unknown as FirebaseAuthPort,
          ),
      },
      { provide: UsersService, useValue: users },
      IdentidadDeSesionService,
      CONTROL_DE_SESION_INERTE,
      { provide: DistributorService, useValue: distribuidoras },
      { provide: SupportSessionResolver, useValue: soporte },
      {
        provide: VetoDeClientesService,
        useValue: { estaVetado: () => Promise.resolve(false) },
      },
      {
        provide: IngresosFallidosService,
        useValue: { registrar: jest.fn() },
      },
      {
        provide: StaffPermissionsService,
        useValue: {
          deUsuario: () =>
            Promise.resolve({ todos: true, rol: null, permisos: [] }),
        },
      },
      // `base` y `redis` se rehacen en cada caso: los servicios los leen por acá.
      {
        provide: getDataSourceToken(),
        useValue: {
          query: (sql: string, p?: unknown[]) => base.query(sql, p),
          transaction: <T>(
            fn: (m: { query: BaseDeEmpresas['query'] }) => Promise<T>,
          ) => base.transaction(fn),
        },
      },
      {
        provide: RedisService,
        useValue: {
          get: (k: string) => redis.get(k),
          setex: (k: string, t: number, v: string) => redis.setex(k, t, v),
          incr: (k: string) => {
            incrsIntentados++;
            return fallasDelIncr.shift()
              ? Promise.reject(new Error('redis caído'))
              : redis.incr(k);
          },
        },
      },
      { provide: EventEmitter2, useValue: eventos },
      AccesoDeLaEmpresa,
      CompanyStatusService,
      Reflector,
      // El mismo orden que `AppModule` (sin el throttler, que no decide acá).
      { provide: APP_GUARD, useClass: AuthGuard },
      { provide: APP_GUARD, useClass: EstadoDeLaEmpresaGuard },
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
  jest.clearAllMocks();
  base = new BaseDeEmpresas();
  redis = new RedisEnMemoria();
  fallasDelIncr = [];
  incrsIntentados = 0;
  AccesoDeLaEmpresa.RETROCESO_MS = [0, 0, 0];
  const empresa = (slug: string, extra: Partial<Empresa> = {}): Empresa => ({
    slug,
    status: 'active',
    subscription: 'active',
    owned: false,
    deleted: false,
    ...extra,
  });
  base.empresas.set(D, empresa('gas-sur'));
  base.empresas.set(OTRA, empresa('gas-norte'));
  base.empresas.set(PROPIA, empresa('prueba-orixtech', { owned: true }));
  base.empresas.set(FACT, empresa('en-mora', { subscription: 'past_due' }));
  firebase.verifyIdToken.mockImplementation((token: string) =>
    token.startsWith('uid-')
      ? Promise.resolve({
          uid: token,
          sub: token,
          email: `${token.slice(4)}@splg.com`,
          email_verified: true,
          auth_time: 1_800_000_000,
          exp: 1_800_003_600,
          firebase: { sign_in_provider: 'password', identities: {} },
        })
      : Promise.reject(
          Object.assign(new Error('Decoding Firebase ID token failed'), {
            code: 'auth/argument-error',
          }),
        ),
  );
  soporte.vigente.mockResolvedValue({
    id: SESION,
    distributorId: D,
    scope: [],
    expiresAt: new Date(Date.now() + 3_600_000),
  });
});

type Metodo = 'get' | 'post';

function pedir(
  metodo: Metodo,
  ruta: string,
  como?: string | null,
  headers: Record<string, string> = {},
) {
  const r = request(app.getHttpServer())[metodo](`/api${ruta}`);
  if (como) {
    r.set('Authorization', `Bearer uid-${como}`);
    r.set('X-Client-Source', ORIGEN[como] ?? 'panel-app');
  }
  for (const [k, v] of Object.entries(headers)) r.set(k, v);
  return r;
}

const cambiarEstado = (
  id: string,
  body: object,
  como: string | null = 'super',
) => pedir('post', `/v3/platform/companies/${id}/status`, como).send(body);

const suspender = (id = D) =>
  cambiarEstado(id, { status: 'suspended', reason: 'Falta de pago' }).expect(
    200,
  );

const codigo = (res: request.Response) => (res.body as { code?: string }).code;

describe('EstadoDeLaEmpresaGuard: la suspendida no opera (guards reales)', () => {
  /** Las rutas núcleo de cada actor de la empresa D. */
  const nucleo: Array<
    [string, Metodo, string, string, Record<string, string>]
  > = [
    ['admin (perfil)', 'get', '/prueba/admin', 'admin', {}],
    ['admin escribiendo', 'post', '/prueba/admin', 'admin', {}],
    ['chofer (perfil)', 'get', '/prueba/chofer', 'chofer', {}],
    [
      'cliente por slug',
      'get',
      '/prueba/cliente',
      'cliente',
      { 'X-Distributor': 'gas-sur' },
    ],
    [
      'cliente por uuid',
      'get',
      '/prueba/cliente',
      'cliente',
      { 'X-Distributor': D },
    ],
  ];

  it.each(nucleo)(
    '%s: 200 activa → 403 COMPANY_SUSPENDED tras suspender → 200 al reactivar',
    async (_n, metodo, ruta, como, headers) => {
      await pedir(metodo, ruta, como, headers).expect((r) =>
        expect([200, 201]).toContain(r.status),
      );

      await suspender();
      const bloqueada = await pedir(metodo, ruta, como, headers).expect(403);
      expect(bloqueada.body).toMatchObject({
        statusCode: 403,
        code: 'COMPANY_SUSPENDED',
      });
      expect((bloqueada.body as { message: string }).message).toMatch(
        /suspendida/,
      );

      await cambiarEstado(D, {
        status: 'active',
        reason: 'Regularizó el pago',
      }).expect(200);
      await pedir(metodo, ruta, como, headers).expect((r) =>
        expect([200, 201]).toContain(r.status),
      );
    },
  );

  it.each([
    ['uuid', D],
    ['slug', 'gas-sur'],
  ])(
    'cliente por %s de una suspendida: 403 COMPANY_SUSPENDED (el mismo código por las dos vías)',
    async (_n, header) => {
      await suspender();
      const r = await pedir('get', '/prueba/cliente', 'cliente', {
        'X-Distributor': header,
      }).expect(403);
      expect(codigo(r)).toBe('COMPANY_SUSPENDED');
      expect(distribuidoras.assertActive).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['uuid inexistente', INEXISTENTE],
    ['uuid dada de baja', D],
    ['slug inexistente', 'no-hay'],
    ['slug dada de baja', 'gas-sur'],
  ])(
    'cliente con %s: 401 INVALID_DISTRIBUTOR como siempre',
    async (n, header) => {
      if (n.includes('baja')) base.empresas.get(D)!.deleted = true;
      const r = await pedir('get', '/prueba/cliente', 'cliente', {
        'X-Distributor': header,
      }).expect(401);
      expect(codigo(r)).toBe('INVALID_DISTRIBUTOR');
    },
  );

  it('la caché del acceso no demora el corte: una lectura previa queda guardada y la suspensión rige igual', async () => {
    await pedir('get', '/prueba/admin', 'admin').expect(200);
    expect(
      [...redis.valores.keys()].some((k) => k.startsWith(`acceso:${D}:0:`)),
    ).toBe(true);
    await suspender();
    await pedir('get', '/prueba/admin', 'admin').expect(403);
    expect(redis.valores.get(`acceso:version:${D}`)).toBe('2'); // antes y después del commit
  });

  it('suspender D no toca a otra empresa', async () => {
    await suspender();
    await pedir('get', '/prueba/admin', 'admin-otra').expect(200);
    await pedir('get', '/prueba/cliente', 'cliente', {
      'X-Distributor': 'gas-norte',
    }).expect(200);
  });

  it('pasar a prueba no corta la operación', async () => {
    await cambiarEstado(D, {
      status: 'trial',
      reason: 'Prueba de 30 días',
    }).expect(200);
    await pedir('get', '/prueba/admin', 'admin').expect(200);
    await pedir('get', '/prueba/chofer', 'chofer').expect(200);
  });

  it('la suscripción decide: distributor.status suspendido solo (dato viejo) no corta; la suscripción suspendida sí', async () => {
    base.empresas.get(D)!.status = 'suspended';
    await pedir('get', '/prueba/admin', 'admin').expect(200);
    Object.assign(base.empresas.get(OTRA)!, { subscription: 'suspended' });
    await pedir('get', '/prueba/admin', 'admin-otra').expect(403);
  });

  describe('lo que una suspendida sigue usando', () => {
    beforeEach(() => suspender());

    it('@SinControlDeAcceso en el método (chat con la plataforma): 200', async () => {
      const r = await pedir('get', '/prueba/chat', 'admin').expect(200);
      expect(r.body).toEqual({ distributorId: D });
    });

    it('@SinControlDeAcceso en la clase (consentimiento del soporte), aun escribiendo: 201', async () => {
      await pedir('post', '/prueba-soporte/approve', 'admin').expect(201);
    });

    it.each([['admin'], ['chofer'], ['cliente']])(
      '@SinDistribuidora (la propia cuenta): %s pasa',
      async (como) => {
        await pedir('get', '/prueba/cuenta', como, {
          'X-Distributor': 'gas-sur',
        }).expect(200);
      },
    );

    it('@Public: pasa', async () => {
      await pedir('get', '/prueba/publica').expect(200);
    });

    it('@PublicIdentificable con un cliente de la suspendida: pasa como el anónimo (lo público sigue público)', async () => {
      const r = await pedir('get', '/prueba/catalogo', 'cliente', {
        'X-Distributor': 'gas-sur',
      }).expect(200);
      expect(r.body).toEqual({ distributorId: D });
    });

    it('cliente sin X-Distributor (sin empresa): pasa', async () => {
      const r = await pedir('get', '/prueba/cliente', 'cliente').expect(200);
      expect(r.body).toEqual({ distributorId: null });
    });

    it('super admin en modo soporte sobre la suspendida: lee (200)', async () => {
      const r = await pedir('get', '/prueba/admin', 'super', {
        'X-Support-Session': SESION,
      }).expect(200);
      expect(r.body).toEqual({ distributorId: D });
    });

    it('super admin en modo soporte sobre la suspendida: escribir es 403 SUPPORT_READ_ONLY (no COMPANY_SUSPENDED)', async () => {
      const r = await pedir('post', '/prueba/admin', 'super', {
        'X-Support-Session': SESION,
      }).expect(403);
      expect(codigo(r)).toBe('SUPPORT_READ_ONLY');
    });

    it('super admin en rutas de plataforma: sigue operando (reactiva)', async () => {
      await cambiarEstado(D, { status: 'active', reason: 'Regularizó' }).expect(
        200,
      );
    });
  });
});

describe('Redis falla al invalidar (caché del acceso precargada)', () => {
  it('suspender con el INCR caído: 503 COMPANY_STATUS_CACHE_UNAVAILABLE, no cambia nada y la empresa sigue operando', async () => {
    await pedir('get', '/prueba/admin', 'admin').expect(200); // queda `full` en la caché
    fallasDelIncr = [true];
    const r = await cambiarEstado(D, {
      status: 'suspended',
      reason: 'Falta de pago',
    }).expect(503);
    expect(codigo(r)).toBe('COMPANY_STATUS_CACHE_UNAVAILABLE');
    expect(base.empresas.get(D)).toMatchObject({
      status: 'active',
      subscription: 'active',
    });
    expect(base.historial).toHaveLength(0);
    expect(eventos.emit).not.toHaveBeenCalled();
    await pedir('get', '/prueba/admin', 'admin').expect(200);
  });

  it('suspender con el INCR posterior caído (todos los reintentos): igual 403, el `full` cacheado ya no se alcanza', async () => {
    await pedir('get', '/prueba/admin', 'admin').expect(200);
    fallasDelIncr = [false, true, true, true, true];
    await cambiarEstado(D, {
      status: 'suspended',
      reason: 'Falta de pago',
    }).expect(200);
    expect(incrsIntentados).toBe(5); // 1 antes + 4 después (1 + 3 reintentos)
    const r = await pedir('get', '/prueba/admin', 'admin').expect(403);
    expect(codigo(r)).toBe('COMPANY_SUSPENDED');
  });

  it('reactivar con el INCR posterior caído: igual 200, el `blocked` cacheado ya no se alcanza', async () => {
    await suspender();
    await pedir('get', '/prueba/admin', 'admin').expect(403); // queda `blocked` en la caché
    fallasDelIncr = [false, true, true, true, true];
    await cambiarEstado(D, {
      status: 'active',
      reason: 'Regularizó el pago',
    }).expect(200);
    await pedir('get', '/prueba/admin', 'admin').expect(200);
  });

  it('reactivar con el INCR caído: 503 y sigue suspendida (no queda reactivada con un `blocked` vivo)', async () => {
    await suspender();
    await pedir('get', '/prueba/admin', 'admin').expect(403);
    fallasDelIncr = [true];
    await cambiarEstado(D, {
      status: 'active',
      reason: 'Regularizó el pago',
    }).expect(503);
    expect(base.empresas.get(D)).toMatchObject({ subscription: 'suspended' });
    await pedir('get', '/prueba/admin', 'admin').expect(403);
  });

  it('el posterior se recupera en un reintento: un solo INCR de más', async () => {
    fallasDelIncr = [false, true, false];
    await suspender();
    expect(incrsIntentados).toBe(3);
  });
});

describe('POST /v3/platform/companies/:id/status (matriz HTTP)', () => {
  it('200: suspende con motivo, devuelve el estado y la fila de historial, invalida y avisa a los sockets', async () => {
    const r = await cambiarEstado(D, {
      status: 'suspended',
      reason: '  Falta de pago de noviembre  ',
    }).expect(200);
    expect(r.body).toMatchObject({
      status: 'suspended',
      lastStatusChange: {
        previousStatus: 'active',
        newStatus: 'suspended',
        reason: 'Falta de pago de noviembre',
        actor: { id: 'super', name: 'Super Plataforma' },
      },
    });
    expect(base.empresas.get(D)).toMatchObject({
      status: 'suspended',
      subscription: 'suspended',
    });
    expect(eventos.emit).toHaveBeenCalledWith(
      EVENTO_EMPRESA_SUSPENDIDA,
      expect.objectContaining({ distributorId: D }),
    );
  });

  it.each([
    ['active → trial', 'active', 'trial', 'active'],
    ['trial → active', 'trial', 'active', 'active'],
    ['trial → suspended', 'trial', 'suspended', 'suspended'],
    ['suspended → trial', 'suspended', 'trial', 'active'],
    ['suspended → active', 'suspended', 'active', 'active'],
  ])('200: %s', async (_n, desde, hacia, reflejo) => {
    Object.assign(base.empresas.get(D)!, {
      subscription: desde,
      status: desde === 'suspended' ? 'suspended' : 'active',
    });
    await cambiarEstado(D, {
      status: hacia,
      reason: 'Motivo del cambio',
    }).expect(200);
    expect(base.empresas.get(D)).toMatchObject({
      subscription: hacia,
      status: reflejo,
    });
  });

  it.each([
    [
      'id que no es uuid',
      'no-uuid',
      { status: 'suspended', reason: 'Falta de pago' },
    ],
    [
      'status de facturación',
      D,
      { status: 'past_due', reason: 'Falta de pago' },
    ],
    [
      'status con la clave del enum',
      D,
      { status: 'SUSPENDED', reason: 'Falta de pago' },
    ],
    ['sin status', D, { reason: 'Falta de pago' }],
    ['sin motivo', D, { status: 'suspended' }],
    ['motivo de 4', D, { status: 'suspended', reason: 'abcd' }],
    [
      'motivo de espacios (4 útiles)',
      D,
      { status: 'suspended', reason: '   abcd   ' },
    ],
    ['motivo de 501', D, { status: 'suspended', reason: 'x'.repeat(501) }],
    ['motivo que no es texto', D, { status: 'suspended', reason: 12345 }],
    [
      'campo de más',
      D,
      { status: 'suspended', reason: 'Falta de pago', actor: 'yo' },
    ],
  ])('400: %s, sin tocar el estado', async (_n, id, body) => {
    await cambiarEstado(id, body).expect(400);
    expect(base.empresas.get(D)).toMatchObject({ subscription: 'active' });
    expect(base.historial).toHaveLength(0);
  });

  it('200 con motivo de 5 y de 500 (bordes)', async () => {
    await cambiarEstado(D, { status: 'trial', reason: 'abcde' }).expect(200);
    await cambiarEstado(D, {
      status: 'active',
      reason: 'y'.repeat(500),
    }).expect(200);
  });

  it('401: sin token', async () => {
    const r = await cambiarEstado(
      D,
      { status: 'suspended', reason: 'Falta de pago' },
      null,
    )
      .set('X-Client-Source', 'panel-app')
      .expect(401);
    expect(codigo(r)).toBe('MISSING_TOKEN');
  });

  it('401: token inválido', async () => {
    await request(app.getHttpServer())
      .post(`/api/v3/platform/companies/${D}/status`)
      .set('Authorization', 'Bearer roto')
      .set('X-Client-Source', 'panel-app')
      .send({ status: 'suspended', reason: 'Falta de pago' })
      .expect(401);
  });

  it.each([['admin'], ['chofer'], ['cliente']])(
    '403: %s (sólo el administrador general)',
    async (como) => {
      await cambiarEstado(
        D,
        { status: 'suspended', reason: 'Falta de pago' },
        como,
      ).expect(403);
      expect(base.empresas.get(D)).toMatchObject({ subscription: 'active' });
    },
  );

  it('403: un admin de otra empresa tampoco', async () => {
    await cambiarEstado(
      D,
      { status: 'suspended', reason: 'Falta de pago' },
      'admin-otra',
    ).expect(403);
  });

  it.each([
    ['inexistente', INEXISTENTE],
    ['dada de baja', D],
  ])('404 COMPANY_NOT_FOUND: empresa %s', async (_n, id) => {
    if (_n === 'dada de baja') base.empresas.get(D)!.deleted = true;
    const r = await cambiarEstado(id, {
      status: 'suspended',
      reason: 'Falta de pago',
    }).expect(404);
    expect(codigo(r)).toBe('COMPANY_NOT_FOUND');
  });

  it.each([
    ['mismo estado', D, 'active', 'COMPANY_STATUS_UNCHANGED'],
    [
      'estado de facturación (past_due)',
      FACT,
      'active',
      'COMPANY_STATUS_NOT_MANAGEABLE',
    ],
    [
      'suspender la empresa propia',
      PROPIA,
      'suspended',
      'PLATFORM_COMPANY_CANNOT_BE_SUSPENDED',
    ],
  ])('409: %s', async (_n, id, status, code) => {
    const r = await cambiarEstado(id, {
      status,
      reason: 'Motivo del cambio',
    }).expect(409);
    expect(codigo(r)).toBe(code);
    expect(base.historial).toHaveLength(0);
    expect(eventos.emit).not.toHaveBeenCalled();
  });

  it('409: suspender dos veces (la segunda ya la encuentra suspendida)', async () => {
    await suspender();
    const r = await cambiarEstado(D, {
      status: 'suspended',
      reason: 'Otra vez',
    }).expect(409);
    expect(codigo(r)).toBe('COMPANY_STATUS_UNCHANGED');
    expect(base.historial).toHaveLength(1);
  });
});

describe('GET /v3/platform/companies/:id/status-history (matriz HTTP)', () => {
  const historial = (id: string, query = '', como: string | null = 'super') =>
    pedir('get', `/v3/platform/companies/${id}/status-history${query}`, como);

  it('200: del más nuevo al más viejo, con anterior, nuevo, motivo, actor y fecha; total aparte', async () => {
    await suspender();
    await cambiarEstado(D, {
      status: 'trial',
      reason: 'Vuelve a prueba',
    }).expect(200);
    await cambiarEstado(D, {
      status: 'active',
      reason: 'Contrató el plan',
    }).expect(200);

    const r = await historial(D, '?limit=2').expect(200);
    const cuerpo = r.body as {
      items: Array<Record<string, unknown>>;
      total: number;
      limit: number;
      offset: number;
    };
    expect(cuerpo).toMatchObject({ total: 3, limit: 2, offset: 0 });
    expect(cuerpo.items).toHaveLength(2);
    expect(cuerpo.items[0]).toMatchObject({
      previousStatus: 'trial',
      newStatus: 'active',
      reason: 'Contrató el plan',
      actor: { id: 'super', name: 'Super Plataforma' },
    });
    expect(typeof cuerpo.items[0].createdAt).toBe('string');
    expect(cuerpo.items[1]).toMatchObject({
      previousStatus: 'suspended',
      newStatus: 'trial',
    });

    const fuera = await historial(D, '?limit=2&offset=10').expect(200);
    expect(fuera.body).toMatchObject({ items: [], total: 3, offset: 10 });
  });

  it('200: sin cambios, lista vacía y total 0', async () => {
    const r = await historial(OTRA).expect(200);
    expect(r.body).toEqual({ items: [], total: 0, limit: 20, offset: 0 });
  });

  it.each([
    ['id que no es uuid', 'no-uuid', ''],
    ['limit 0', D, '?limit=0'],
    ['limit 101', D, '?limit=101'],
    ['limit no numérico', D, '?limit=muchos'],
    ['offset negativo', D, '?offset=-1'],
    ['offset decimal', D, '?offset=1.5'],
  ])('400: %s', async (_n, id, query) => {
    await historial(id, query).expect(400);
  });

  it('401: sin token', async () => {
    await historial(D, '', null)
      .set('X-Client-Source', 'panel-app')
      .expect(401);
  });

  it.each([['admin'], ['chofer'], ['cliente']])('403: %s', async (como) => {
    await historial(D, '', como).expect(403);
  });

  it.each([
    ['inexistente', INEXISTENTE],
    ['dada de baja', D],
  ])('404 COMPANY_NOT_FOUND: empresa %s', async (_n, id) => {
    if (_n === 'dada de baja') base.empresas.get(D)!.deleted = true;
    const r = await historial(id).expect(404);
    expect(codigo(r)).toBe('COMPANY_NOT_FOUND');
  });
});
