import {
  Controller,
  Get,
  VERSION_NEUTRAL,
  VersioningType,
  type INestApplication,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import {
  ThrottlerModule,
  ThrottlerStorage,
  ThrottlerStorageService,
} from '@nestjs/throttler';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Server } from 'http';
import request from 'supertest';
import { AdminService } from '../../admin/admin.service';
import { PermissionGuard } from '../../admin/guards/permission.guard';
import { StaffPermissionsService } from '../../admin/staff-permissions.service';
import { SesionAuditService } from '../../audit/data/sesion-audit.service';
import { RoleType } from '../../common/constants/role-type.enum';
import { Auth } from '../../common/decorators/auth.decorator';
import { CurrentDistributor } from '../../common/decorators/current-distributor.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import {
  Public,
  PublicIdentificable,
} from '../../common/decorators/isPublic.decorator';
import { GlobalExceptionFilter } from '../../common/filters/global-exception.filter';
import { AlcanceGuard } from '../../common/guards/alcance.guard';
import { AppThrottlerGuard } from '../../common/guards/app-throttler.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { crearValidationPipe } from '../../common/validation/validation-pipe';
import { VetoDeClientesService } from '../../customer/veto/veto-de-clientes.service';
import { DistributorService } from '../../distributor/distributor.service';
import { FirebaseAuthPort } from '../../firebase/ports/firebase-auth.port';
import { AccesoDeLaEmpresa } from '../../platform/access/acceso-de-la-empresa.service';
import { EstadoDeLaEmpresaGuard } from '../../platform/access/estado-de-la-empresa.guard';
import { RedisService } from '../../redis/redis.service';
import { SupportSessionResolver } from '../../support/application/support-session.resolver';
import { User } from '../../users/entities/user.entity';
import { UserPhotoService } from '../../users/user-photo.service';
import { UsersService } from '../../users/users.service';
import { AuthService } from '../auth.service';
import { AuthGuard } from '../guards/jwt-auth.guard';
import { IdentidadDeSesionService } from '../identidad/identidad-de-sesion.service';
import { BaseDeSesionesFalsa } from '../testing/base-de-sesiones-falsa';
import { AuthV3Controller } from './auth-v3.controller';
import { ControlDeSesionService } from './control-de-sesion.service';
import {
  MotivoDeCierreDeSesion,
  UserSession,
} from './entities/user-session.entity';
import { IngresosFallidosService } from './ingresos-fallidos.service';
import { EVENTO_SESIONES_REEMPLAZADAS } from './sesion-reemplazada.event';
import { SesionesService } from './sesiones.service';

/**
 * Sesión única de punta a punta por HTTP: los guards globales de verdad y en
 * el orden de `AppModule` (throttler, `AuthGuard`, `EstadoDeLaEmpresaGuard`,
 * roles, permisos y modo soporte), el `ControlDeSesionService` real (caché en
 * un Redis en memoria, con la base de respaldo) y el `SesionesService` real
 * sobre la base en memoria de sesiones (con su lock por usuario). El token de
 * prueba ES el uid de Firebase.
 */

const D = '3f1c5a52-6a3e-4d6c-9a0e-2f7b6a1d9c11';
const SUSPENDIDA = '9b2d4c6e-8f0a-4b1c-9d3e-5f7a9b1c3d5e';
const INEXISTENTE = '00000000-0000-4000-8000-000000000000';

@Controller('prueba')
class RutasDePruebaController {
  @Get('admin')
  @Auth(RoleType.ADMIN, RoleType.SUPER_ADMIN)
  admin(
    @CurrentUser() u: AuthenticatedUser,
    @CurrentDistributor() d: string | null,
  ) {
    return { userId: u.user_id, distributorId: d };
  }

  @Get('cliente')
  @Auth(RoleType.CUSTOMER)
  cliente() {
    return { ok: true };
  }

  @Get('chofer')
  @Auth(RoleType.DELIVERY)
  chofer() {
    return { ok: true };
  }

  @Get('publica')
  @Public()
  publica() {
    return { ok: true };
  }

  @Get('catalogo')
  @PublicIdentificable()
  catalogo(@CurrentUser() u: AuthenticatedUser | undefined) {
    return { userId: u?.user_id ?? null };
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
    emailVerified: true,
    phoneVerified: false,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    role: { roleId: `rol-${rol}`, type: rol, name: rol },
    addresses: [],
    ...datos,
  }) as unknown as User;

const USUARIOS: User[] = [
  usuario('admin', RoleType.ADMIN, { admins: [{ distributorId: D }] as never }),
  usuario('admin-suspendida', RoleType.ADMIN, {
    admins: [{ distributorId: SUSPENDIDA }] as never,
  }),
  usuario('otro-admin', RoleType.ADMIN, {
    admins: [{ distributorId: D }] as never,
  }),
  usuario('bloqueado', RoleType.ADMIN, {
    admins: [{ distributorId: D }] as never,
    blocked: true,
  }),
  usuario('super', RoleType.SUPER_ADMIN),
  usuario('cliente', RoleType.CUSTOMER),
  usuario('chofer', RoleType.DELIVERY, {
    delivery: { userId: 'chofer', distributorId: D } as never,
  }),
];

const ORIGEN: Record<string, string> = {
  cliente: 'customer-app',
  chofer: 'driver-app',
};

/** Un Redis en memoria con lo que usa el control (y la opción de caerse). */
class RedisDePrueba {
  datos = new Map<string, string>();
  caido = false;
  get(k: string) {
    return this.op(() => this.datos.get(k) ?? null);
  }
  setex(k: string, _ttl: number, v: string) {
    return this.op(() => void this.datos.set(k, v));
  }
  setexSiNoExiste(k: string, _ttl: number, v: string) {
    return this.op(() => {
      if (this.datos.has(k)) return false;
      this.datos.set(k, v);
      return true;
    });
  }
  private op<T>(fn: () => T): Promise<T> {
    return this.caido
      ? Promise.reject(new Error('ECONNREFUSED'))
      : Promise.resolve(fn());
  }
}

let app: INestApplication<Server>;
let base: BaseDeSesionesFalsa;
let redis: RedisDePrueba;
let config: Record<string, unknown>;
let baseCaida: boolean;
/** `auth_time` de los tokens (segundos): subirlo es un inicio de sesión nuevo. */
let inicioDeSesion: number;
const suspendidas = new Set<string>([SUSPENDIDA]);
const eventos = { emit: jest.fn() };
const auditoria = { registrarIngreso: jest.fn(), registrarSalida: jest.fn() };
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
  marcarEmailVerificado: jest.fn(),
  findOne: jest.fn((id: string) =>
    Promise.resolve(USUARIOS.find((u) => u.userId === id)),
  ),
  findById: jest.fn(),
  findOneByEmail: jest.fn(),
};

interface Cuerpo {
  code?: string;
  message?: string;
  userId?: string | null;
  distributorId?: string | null;
  closedSessions?: number;
  session?: { sessionId: string } | null;
}
const cuerpo = (res: request.Response) => res.body as Cuerpo;

/** Un pedido como la cuenta `como` (su token es su uid), desde su aplicación. */
function pedir(
  ruta: string,
  {
    como,
    sesion,
    metodo = 'get',
    headers = {},
    body,
  }: {
    como?: string;
    sesion?: string;
    metodo?: 'get' | 'post';
    headers?: Record<string, string>;
    body?: object;
  } = {},
) {
  const r = request(app.getHttpServer())[metodo](`/api/${ruta}`);
  if (como) r.set('Authorization', `Bearer uid-${como}`);
  r.set('X-Client-Source', (como && ORIGEN[como]) ?? 'panel-app');
  if (sesion !== undefined) r.set('X-Session-Id', sesion);
  for (const [k, v] of Object.entries(headers)) r.set(k, v);
  return body ? r.send(body) : r;
}

/** Abre la sesión del dispositivo y devuelve su `sessionId`. */
async function ingresar(como: string, deviceId: string): Promise<string> {
  const res = await pedir('v3/auth/session', {
    como,
    metodo: 'post',
    body: { deviceId },
  });
  expect(res.status).toBe(200);
  return cuerpo(res).session!.sessionId;
}

beforeAll(async () => {
  const modulo = await Test.createTestingModule({
    imports: [
      ThrottlerModule.forRoot({ throttlers: [{ ttl: 60_000, limit: 1000 }] }),
    ],
    controllers: [AuthV3Controller, RutasDePruebaController],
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
      {
        provide: ConfigService,
        useValue: { get: (k: string) => config[k] },
      },
      {
        provide: getRepositoryToken(UserSession),
        useValue: {
          findOne: ({ where }: { where: { sessionId: string } }) =>
            baseCaida
              ? Promise.reject(new Error('base caída'))
              : Promise.resolve(
                  base.sesiones.find(
                    (s) =>
                      s.sessionId.toLowerCase() ===
                      where.sessionId.toLowerCase(),
                  ) ?? null,
                ),
        },
      },
      {
        provide: RedisService,
        useValue: {
          get: (k: string) => redis.get(k),
          setex: (k: string, t: number, v: string) => redis.setex(k, t, v),
          setexSiNoExiste: (k: string, t: number, v: string) =>
            redis.setexSiNoExiste(k, t, v),
        },
      },
      ControlDeSesionService,
      {
        provide: SesionesService,
        useFactory: (control: ControlDeSesionService) =>
          new SesionesService(
            {
              transaction: (fn: never) => base.dataSource.transaction(fn),
            } as never,
            users as unknown as UsersService,
            auditoria as unknown as SesionAuditService,
            firebase as unknown as FirebaseAuthPort,
            control,
            eventos as unknown as EventEmitter2,
          ),
        inject: [ControlDeSesionService],
      },
      { provide: UsersService, useValue: users },
      IdentidadDeSesionService,
      {
        provide: IngresosFallidosService,
        useValue: { registrar: jest.fn() },
      },
      { provide: UserPhotoService, useValue: { firmar: jest.fn() } },
      {
        provide: DistributorService,
        useValue: { empresaPropiaVigente: () => Promise.resolve(null) },
      },
      { provide: SupportSessionResolver, useValue: soporte },
      {
        provide: VetoDeClientesService,
        useValue: { estaVetado: () => Promise.resolve(false) },
      },
      {
        provide: StaffPermissionsService,
        useValue: {
          deUsuario: () =>
            Promise.resolve({ todos: true, rol: null, permisos: [] }),
        },
      },
      {
        provide: AccesoDeLaEmpresa,
        useValue: {
          vigente: (id: string) =>
            Promise.resolve({
              nivel: suspendidas.has(id) ? 'blocked' : 'full',
            }),
        },
      },
      Reflector,
      // Los mismos guards globales y en el mismo orden que `AppModule`.
      { provide: APP_GUARD, useClass: AppThrottlerGuard },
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
  app.get<ThrottlerStorageService>(ThrottlerStorage).storage.clear();
  base = new BaseDeSesionesFalsa();
  redis = new RedisDePrueba();
  config = {};
  baseCaida = false;
  ControlDeSesionService.RETROCESO_MS = [0, 0, 0];
  // Los tokens de prueba son de un inicio de sesión anterior a «ahora».
  inicioDeSesion = Math.floor(Date.now() / 1000) - 3600;
  firebase.verifyIdToken.mockImplementation((token: string) =>
    token.startsWith('uid-')
      ? Promise.resolve({
          uid: token,
          sub: token,
          email: `${token.slice('uid-'.length)}@splg.com`,
          email_verified: true,
          auth_time: inicioDeSesion,
          exp: inicioDeSesion + 3600,
          firebase: { sign_in_provider: 'password', identities: {} },
        })
      : Promise.reject(
          Object.assign(new Error('Decoding Firebase ID token failed'), {
            code: 'auth/argument-error',
          }),
        ),
  );
});

describe('POST /v3/auth/session: el último ingreso reemplaza al anterior', () => {
  it('200: devuelve el sessionId; la sesión del otro navegador queda cerrada con replaced y su Salida asentada', async () => {
    const vieja = await ingresar('admin', 'navegador-0001');
    const nueva = await ingresar('admin', 'navegador-0002');

    expect(nueva).not.toBe(vieja);
    expect(base.abiertas().map((s) => s.sessionId)).toEqual([nueva]);
    expect(base.sesiones.find((s) => s.sessionId === vieja)?.closeReason).toBe(
      MotivoDeCierreDeSesion.REPLACED,
    );
    expect(eventos.emit).toHaveBeenCalledWith(EVENTO_SESIONES_REEMPLAZADAS, {
      userId: 'admin',
      sessionIds: [vieja],
    });
    expect(auditoria.registrarSalida).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'admin', motivo: 'replaced' }),
    );
  });

  it('200: el mismo navegador (pestañas, recargas) reusa su sesión y no reemplaza nada', async () => {
    const a = await ingresar('admin', 'navegador-0001');
    const b = await ingresar('admin', 'navegador-0001');

    expect(b).toBe(a);
    expect(base.abiertas()).toHaveLength(1);
    expect(eventos.emit).not.toHaveBeenCalled();
  });

  it('dos ingresos simultáneos de dispositivos distintos: exactamente una abierta, y la otra recibe SESSION_REPLACED', async () => {
    const [r1, r2] = await Promise.all([
      pedir('v3/auth/session', {
        como: 'admin',
        metodo: 'post',
        body: { deviceId: 'navegador-0001' },
      }),
      pedir('v3/auth/session', {
        como: 'admin',
        metodo: 'post',
        body: { deviceId: 'navegador-0002' },
      }),
    ]);
    const ids = [r1, r2].map((r) => cuerpo(r).session!.sessionId);

    const abiertas = base.abiertas().map((s) => s.sessionId);
    expect(abiertas).toHaveLength(1);
    const perdedora = ids.find((id) => !abiertas.includes(id))!;
    const estados = await Promise.all(
      ids.map((id) =>
        pedir('prueba/admin', { como: 'admin', sesion: id }).then((r) => [
          r.status,
          cuerpo(r).code ?? null,
        ]),
      ),
    );
    expect(estados.sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual([
      [200, null],
      [401, 'SESSION_REPLACED'],
    ]);
    expect(perdedora).toBeDefined();
  });

  it('no mira X-Session-Id: con la sesión reemplazada se puede volver a entrar (aun con la exigencia prendida)', async () => {
    config.SESION_UNICA_PANEL = true;
    const vieja = await ingresar('admin', 'navegador-0001');
    await ingresar('admin', 'navegador-0002');
    inicioDeSesion += 60;

    const res = await pedir('v3/auth/session', {
      como: 'admin',
      sesion: vieja,
      metodo: 'post',
      body: { deviceId: 'navegador-0001' },
    });
    expect(res.status).toBe(200);
  });

  it('503 SESSION_CACHE_UNAVAILABLE: con Redis caído no se reemplaza nada (la otra sigue abierta y válida)', async () => {
    const vieja = await ingresar('admin', 'navegador-0001');
    redis.caido = true;

    const res = await pedir('v3/auth/session', {
      como: 'admin',
      metodo: 'post',
      body: { deviceId: 'navegador-0002' },
    });
    expect([res.status, cuerpo(res).code]).toEqual([
      503,
      'SESSION_CACHE_UNAVAILABLE',
    ]);
    expect(base.abiertas().map((s) => s.sessionId)).toEqual([vieja]);
    redis.caido = false;
    expect(
      (await pedir('prueba/admin', { como: 'admin', sesion: vieja })).status,
    ).toBe(200);
  });

  it('falla la marca de cerrada después del commit y Redis vuelve: la reemplazada igual es 401', async () => {
    const vieja = await ingresar('admin', 'navegador-0001');
    expect(
      (await pedir('prueba/admin', { como: 'admin', sesion: vieja })).status,
    ).toBe(200);
    ControlDeSesionService.RETROCESO_MS = [0];
    // La marca pendiente entra; las de cerrada (dos intentos) fallan.
    const setex = redis.setex.bind(redis);
    let llamadas = 0;
    redis.setex = (k: string, t: number, v: string) =>
      ++llamadas === 1 ? setex(k, t, v) : Promise.reject(new Error('caído'));
    await ingresar('admin', 'navegador-0002');
    redis.setex = setex;

    const res = await pedir('prueba/admin', { como: 'admin', sesion: vieja });
    expect([res.status, cuerpo(res).code]).toEqual([401, 'SESSION_REPLACED']);
    expect(llamadas).toBe(3);
  });

  describe('con la sesión única exigida (SESION_UNICA_PANEL)', () => {
    beforeEach(() => (config.SESION_UNICA_PANEL = true));

    it('401 SESSION_REPLACED: el reemplazado tampoco vuelve con otro deviceId', async () => {
      await ingresar('admin', 'navegador-0001');
      inicioDeSesion += 60;
      const ultima = await ingresar('admin', 'navegador-0002');
      inicioDeSesion -= 60;

      const res = await pedir('v3/auth/session', {
        como: 'admin',
        metodo: 'post',
        body: { deviceId: 'navegador-inventado' },
      });
      expect([res.status, cuerpo(res).code]).toEqual([401, 'SESSION_REPLACED']);
      expect(base.abiertas().map((s) => s.sessionId)).toEqual([ultima]);
    });

    it('401 SESSION_CLOSED: después de «salir de todos», el token de antes no abre sesión en ningún dispositivo', async () => {
      const id = await ingresar('admin', 'navegador-0001');
      const salida = await pedir('v3/auth/logout', {
        como: 'admin',
        sesion: id,
        metodo: 'post',
        body: { deviceId: 'navegador-0001', revokeAll: true },
      });
      expect(salida.status).toBe(200);

      const res = await pedir('v3/auth/session', {
        como: 'admin',
        metodo: 'post',
        body: { deviceId: 'navegador-0002' },
      });
      expect([res.status, cuerpo(res).code]).toEqual([401, 'SESSION_CLOSED']);
      expect(base.abiertas()).toHaveLength(0);
    });

    it('401 SESSION_REPLACED: el navegador reemplazado no vuelve con el mismo inicio de sesión de Firebase', async () => {
      await ingresar('admin', 'navegador-0001');
      inicioDeSesion += 60;
      const ultima = await ingresar('admin', 'navegador-0002');
      inicioDeSesion -= 60;

      const res = await pedir('v3/auth/session', {
        como: 'admin',
        metodo: 'post',
        body: { deviceId: 'navegador-0001' },
      });

      expect(res.status).toBe(401);
      expect(cuerpo(res).code).toBe('SESSION_REPLACED');
      // El último ingreso sigue adentro.
      expect(base.abiertas().map((s) => s.sessionId)).toEqual([ultima]);
    });

    it('200: con un inicio de sesión nuevo vuelve y reemplaza al otro', async () => {
      await ingresar('admin', 'navegador-0001');
      inicioDeSesion += 60;
      const otra = await ingresar('admin', 'navegador-0002');
      inicioDeSesion += 60;

      await ingresar('admin', 'navegador-0001');
      const res = await pedir('prueba/admin', { como: 'admin', sesion: otra });
      expect(cuerpo(res).code).toBe('SESSION_REPLACED');
    });
  });
});

describe('AuthGuard: X-Session-Id en toda ruta autenticada', () => {
  it('200: con la sesión abierta del usuario y de la aplicación', async () => {
    const id = await ingresar('admin', 'navegador-0001');
    const res = await pedir('prueba/admin', { como: 'admin', sesion: id });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ userId: 'admin', distributorId: D });
  });

  it('401 SESSION_REPLACED: la sesión vieja después de ingresar en otro navegador (también en v3/auth/me)', async () => {
    const vieja = await ingresar('admin', 'navegador-0001');
    await ingresar('admin', 'navegador-0002');

    for (const ruta of ['prueba/admin', 'v3/auth/me']) {
      const res = await pedir(ruta, { como: 'admin', sesion: vieja });
      expect([res.status, cuerpo(res).code]).toEqual([401, 'SESSION_REPLACED']);
      expect(cuerpo(res).message).toBe(
        'Tu sesión se abrió en otro lugar: volvé a iniciar sesión para seguir acá',
      );
    }
  });

  it('401 SESSION_REPLACED aunque la sesión vieja estuviera en la caché como abierta', async () => {
    const vieja = await ingresar('admin', 'navegador-0001');
    expect(
      (await pedir('prueba/admin', { como: 'admin', sesion: vieja })).status,
    ).toBe(200);
    await ingresar('admin', 'navegador-0002');

    const res = await pedir('prueba/admin', { como: 'admin', sesion: vieja });
    expect(cuerpo(res).code).toBe('SESSION_REPLACED');
  });

  it('401 SESSION_CLOSED: la sesión después de salir', async () => {
    const id = await ingresar('admin', 'navegador-0001');
    const salida = await pedir('v3/auth/logout', {
      como: 'admin',
      sesion: id,
      metodo: 'post',
      body: { deviceId: 'navegador-0001' },
    });
    expect(salida.status).toBe(200);

    const res = await pedir('prueba/admin', { como: 'admin', sesion: id });
    expect([res.status, cuerpo(res).code]).toEqual([401, 'SESSION_CLOSED']);
  });

  it('401 SESSION_CLOSED: cerrada por otro motivo (bloqueo, baja, vencida…) fuera de la caché', async () => {
    const id = await ingresar('admin', 'navegador-0001');
    const fila = base.sesiones.find((s) => s.sessionId === id)!;
    fila.closedAt = new Date();
    fila.closeReason = MotivoDeCierreDeSesion.PASSWORD_CHANGED;

    const res = await pedir('prueba/admin', { como: 'admin', sesion: id });
    expect(cuerpo(res).code).toBe('SESSION_CLOSED');
  });

  it('200: la salida (logout) no mira X-Session-Id: se puede salir con una sesión reemplazada', async () => {
    config.SESION_UNICA_PANEL = true;
    const vieja = await ingresar('admin', 'navegador-0001');
    await ingresar('admin', 'navegador-0002');

    const res = await pedir('v3/auth/logout', {
      como: 'admin',
      sesion: vieja,
      metodo: 'post',
      body: { deviceId: 'navegador-0001' },
    });
    expect(res.status).toBe(200);
    expect(cuerpo(res).closedSessions).toBe(0);
  });

  it.each([
    ['no es un uuid', () => 'cualquier-cosa'],
    ['no existe', () => INEXISTENTE],
    ['dos valores', () => `${INEXISTENTE}, ${INEXISTENTE}`],
  ])('401 SESSION_INVALID: %s', async (_caso, id) => {
    const res = await pedir('prueba/admin', { como: 'admin', sesion: id() });
    expect([res.status, cuerpo(res).code]).toEqual([401, 'SESSION_INVALID']);
  });

  it('401 SESSION_INVALID: la sesión de otro usuario', async () => {
    const ajena = await ingresar('otro-admin', 'navegador-0001');
    const res = await pedir('prueba/admin', { como: 'admin', sesion: ajena });
    expect(cuerpo(res).code).toBe('SESSION_INVALID');
  });

  it('401 SESSION_INVALID: una sesión de la cuenta abierta desde otra aplicación', async () => {
    const id = await ingresar('admin', 'navegador-0001');
    base.sesiones.find((s) => s.sessionId === id)!.clientSource =
      'customer-app' as never;
    const res = await pedir('prueba/admin', { como: 'admin', sesion: id });
    expect(cuerpo(res).code).toBe('SESSION_INVALID');
  });

  it('401: sin token gana MISSING_TOKEN y con la cuenta bloqueada ACCOUNT_BLOCKED (la sesión va después)', async () => {
    const sinToken = await pedir('prueba/admin', { sesion: INEXISTENTE });
    expect(cuerpo(sinToken).code).toBe('MISSING_TOKEN');
    const bloqueado = await pedir('prueba/admin', {
      como: 'bloqueado',
      sesion: INEXISTENTE,
    });
    expect(cuerpo(bloqueado).code).toBe('ACCOUNT_BLOCKED');
  });

  it('401 antes que 403: una sesión reemplazada en una empresa suspendida es SESSION_REPLACED; la vigente, COMPANY_SUSPENDED', async () => {
    const vieja = await ingresar('admin-suspendida', 'navegador-0001');
    const nueva = await ingresar('admin-suspendida', 'navegador-0002');

    const reemplazada = await pedir('prueba/admin', {
      como: 'admin-suspendida',
      sesion: vieja,
    });
    expect([reemplazada.status, cuerpo(reemplazada).code]).toEqual([
      401,
      'SESSION_REPLACED',
    ]);
    const vigente = await pedir('prueba/admin', {
      como: 'admin-suspendida',
      sesion: nueva,
    });
    expect([vigente.status, cuerpo(vigente).code]).toEqual([
      403,
      'COMPANY_SUSPENDED',
    ]);
  });

  it('superadmin incluido: reemplazado, recibe 401 SESSION_REPLACED aun en modo soporte (antes del 403 de soporte)', async () => {
    const vieja = await ingresar('super', 'navegador-0001');
    await ingresar('super', 'navegador-0002');

    const res = await pedir('prueba/admin', {
      como: 'super',
      sesion: vieja,
      headers: { 'X-Support-Session': INEXISTENTE },
    });
    expect([res.status, cuerpo(res).code]).toEqual([401, 'SESSION_REPLACED']);
    expect(soporte.vigente).not.toHaveBeenCalled();
  });

  it('las apps validan el encabezado si viene: el cliente reemplazado recibe SESSION_REPLACED', async () => {
    const vieja = await ingresar('cliente', 'celular-00001');
    await ingresar('cliente', 'tablet-000001');

    const res = await pedir('prueba/cliente', {
      como: 'cliente',
      sesion: vieja,
    });
    expect(cuerpo(res).code).toBe('SESSION_REPLACED');
  });

  it('500 si la base no responde y la sesión no está en la caché: nunca se deja pasar sin verificar', async () => {
    baseCaida = true;
    const res = await pedir('prueba/admin', {
      como: 'admin',
      sesion: INEXISTENTE,
    });
    expect(res.status).toBe(500);
  });

  it('con Redis caído se verifica contra la base: la vigente pasa y la reemplazada no', async () => {
    const vieja = await ingresar('admin', 'navegador-0001');
    const nueva = await ingresar('admin', 'navegador-0002');
    redis.caido = true;

    const ok = await pedir('prueba/admin', { como: 'admin', sesion: nueva });
    const no = await pedir('prueba/admin', { como: 'admin', sesion: vieja });
    expect([ok.status, no.status, cuerpo(no).code]).toEqual([
      200,
      401,
      'SESSION_REPLACED',
    ]);
  });
});

describe('exigencia por aplicación', () => {
  it('por omisión nadie la exige: el panel y las apps sin el encabezado pasan como siempre', async () => {
    for (const [ruta, como] of [
      ['prueba/admin', 'admin'],
      // El super admin sin soporte no opera una empresa (403 de soporte): su
      // ruta de cuenta.
      ['v3/auth/me', 'super'],
      ['prueba/cliente', 'cliente'],
      ['prueba/chofer', 'chofer'],
    ]) {
      expect((await pedir(ruta, { como })).status).toBe(200);
    }
  });

  it('SESION_UNICA_PANEL: el panel sin el encabezado es 401 SESSION_REQUIRED (admin y superadmin); las apps no', async () => {
    config.SESION_UNICA_PANEL = true;

    for (const como of ['admin', 'super']) {
      const res = await pedir('prueba/admin', { como });
      expect([res.status, cuerpo(res).code]).toEqual([401, 'SESSION_REQUIRED']);
    }
    expect((await pedir('v3/auth/me', { como: 'admin' })).status).toBe(401);
    expect((await pedir('prueba/cliente', { como: 'cliente' })).status).toBe(
      200,
    );
    expect((await pedir('prueba/chofer', { como: 'chofer' })).status).toBe(200);
  });

  it('SESION_UNICA_PANEL: abrir sesión, salir, las públicas y las públicas identificables no la exigen', async () => {
    config.SESION_UNICA_PANEL = true;

    const abrir = await pedir('v3/auth/session', {
      como: 'admin',
      metodo: 'post',
      body: { deviceId: 'navegador-0001' },
    });
    const salir = await pedir('v3/auth/logout', {
      como: 'admin',
      metodo: 'post',
      body: { deviceId: 'navegador-0001' },
    });
    const publica = await pedir('prueba/publica', { como: 'admin' });
    const catalogo = await pedir('prueba/catalogo', { como: 'admin' });
    expect([
      abrir.status,
      salir.status,
      publica.status,
      catalogo.status,
    ]).toEqual([200, 200, 200, 200]);
    // La identificable sigue identificando aunque no venga la sesión.
    expect(cuerpo(catalogo).userId).toBe('admin');
  });

  it('SESION_UNICA_APPS: las dos apps sin el encabezado son 401 SESSION_REQUIRED; el panel no', async () => {
    config.SESION_UNICA_APPS = true;

    for (const [ruta, como] of [
      ['prueba/cliente', 'cliente'],
      ['prueba/chofer', 'chofer'],
    ]) {
      const res = await pedir(ruta, { como });
      expect([res.status, cuerpo(res).code]).toEqual([401, 'SESSION_REQUIRED']);
    }
    expect((await pedir('prueba/admin', { como: 'admin' })).status).toBe(200);
  });

  it('con la exigencia, la sesión vigente pasa', async () => {
    config.SESION_UNICA_PANEL = true;
    config.SESION_UNICA_APPS = true;
    const panel = await ingresar('admin', 'navegador-0001');
    const app = await ingresar('chofer', 'telefono-0001');

    expect(
      (await pedir('prueba/admin', { como: 'admin', sesion: panel })).status,
    ).toBe(200);
    expect(
      (await pedir('prueba/chofer', { como: 'chofer', sesion: app })).status,
    ).toBe(200);
  });
});
