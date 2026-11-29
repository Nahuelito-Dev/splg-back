import {
  NotFoundException,
  VERSION_NEUTRAL,
  VersioningType,
  type INestApplication,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  ThrottlerModule,
  ThrottlerStorage,
  ThrottlerStorageService,
} from '@nestjs/throttler';
import type { Server } from 'http';
import request from 'supertest';
import { AdminService } from '../../admin/admin.service';
import { PermissionGuard } from '../../admin/guards/permission.guard';
import { StaffPermissionsService } from '../../admin/staff-permissions.service';
import { SesionAuditService } from '../../audit/data/sesion-audit.service';
import { RoleType } from '../../common/constants/role-type.enum';
import { GlobalExceptionFilter } from '../../common/filters/global-exception.filter';
import { AlcanceGuard } from '../../common/guards/alcance.guard';
import { AppThrottlerGuard } from '../../common/guards/app-throttler.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { crearValidationPipe } from '../../common/validation/validation-pipe';
import { DistributorService } from '../../distributor/distributor.service';
import { FirebaseAuthPort } from '../../firebase/ports/firebase-auth.port';
import { VetoDeClientesService } from '../../customer/veto/veto-de-clientes.service';
import { SupportSessionResolver } from '../../support/application/support-session.resolver';
import { User } from '../../users/entities/user.entity';
import { UserPhotoService } from '../../users/user-photo.service';
import { UsersService } from '../../users/users.service';
import { AuthService } from '../auth.service';
import { AuthGuard } from '../guards/jwt-auth.guard';
import { IdentidadDeSesionService } from '../identidad/identidad-de-sesion.service';
import { CONTROL_DE_SESION_INERTE } from '../testing/control-de-sesion-inerte';
import { BaseDeSesionesFalsa } from '../testing/base-de-sesiones-falsa';
import { AuthV3Controller } from './auth-v3.controller';
import { IngresosFallidosService } from './ingresos-fallidos.service';
import { SesionesService } from './sesiones.service';
import { ControlDeSesionService } from './control-de-sesion.service';
import { EventEmitter2 } from '@nestjs/event-emitter';

/**
 * Matriz HTTP de `GET /v3/auth/me`, `POST /v3/auth/session` y
 * `POST /v3/auth/logout`, con los guards globales de verdad y en el orden de
 * `AppModule`, el `AuthService` real (sobre un Firebase de prueba) y la regla
 * real de identidad. El token de prueba ES el uid de Firebase.
 */

const usuario = (
  userId: string,
  rol: RoleType | null,
  datos: Partial<User> = {},
): User =>
  ({
    userId,
    email: `${userId}@splg.com`,
    fullName: `Nombre de ${userId}`,
    firebaseUid: `uid-${userId}`,
    blocked: false,
    phoneVerified: false,
    emailVerified: false,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    role: rol ? { roleId: `rol-${rol}`, type: rol, name: rol } : undefined,
    addresses: [],
    ...datos,
  }) as unknown as User;

/** Las cuentas de la base de prueba. */
function cuentas(): User[] {
  return [
    usuario('admin', RoleType.ADMIN, {
      admins: [{ distributorId: 'dist-a' }] as never,
    }),
    usuario('super', RoleType.SUPER_ADMIN),
    usuario('cliente', RoleType.CUSTOMER, {
      customer: { userId: 'cliente', notificationToken: 'push-1' } as never,
    }),
    usuario('chofer', RoleType.DELIVERY, {
      delivery: { userId: 'chofer', distributorId: 'dist-a' } as never,
    }),
    usuario('bloqueado', RoleType.CUSTOMER, { blocked: true }),
    usuario('sin-rol', null),
    usuario('admin-huerfano', RoleType.ADMIN, { admins: [] }),
    // Cuenta vieja, sin uid: entra por correo sólo con el correo verificado.
    usuario('sin-uid', RoleType.CUSTOMER, { firebaseUid: undefined }),
    // Para los cupos (429): cuentas que no usa ningún otro caso.
    usuario('cupo-me', RoleType.CUSTOMER),
    usuario('cupo-session', RoleType.CUSTOMER),
    usuario('cupo-logout', RoleType.CUSTOMER),
  ];
}

const ORIGEN: Partial<Record<RoleType, string>> = {
  [RoleType.DELIVERY]: 'driver-app',
  [RoleType.CUSTOMER]: 'customer-app',
};

/** `auth_time` de los tokens de prueba (segundos). */
let inicioDeSesion = 1_800_000_000;
let base: BaseDeSesionesFalsa;
let usuarios: User[];
/** uid de Firebase → `email_verified` del token. */
let correoVerificado: Record<string, boolean>;
/** uid de Firebase → proveedor del ingreso (por omisión `password`). */
let proveedores: Record<string, string>;

const firebase = {
  verifyIdToken: jest.fn(),
  revokeRefreshTokens: jest.fn(),
};
const auditoria = { registrarIngreso: jest.fn(), registrarSalida: jest.fn() };
const ingresos = { registrar: jest.fn() };
const soporte = { vigente: jest.fn() };
const distribuidoras = {
  findBySlug: jest.fn(),
  assertActive: jest.fn(),
  empresaPropiaVigente: jest.fn(),
};
const users = {
  findParaSesion: jest.fn(),
  vincularFirebaseUid: jest.fn(),
  marcarEmailVerificado: jest.fn(),
  findOne: jest.fn(),
  findById: jest.fn(),
  findOneByEmail: jest.fn(),
};

interface Cuerpo {
  statusCode?: number;
  message?: string | string[];
  code?: string;
  authCode?: string;
  status?: string;
  user_id?: string;
  email?: string;
  role?: { type: string };
  user?: { user_id: string; email: string; email_verified: boolean } | null;
  profile?: { email: string; fullName: string | null; photoUrl: string | null };
  session?: null | {
    sessionId: string;
    deviceId: string | null;
    clientSource: string;
    createdAt: string;
    lastSeenAt: string;
    expiresAt: string;
  };
  closedSessions?: number;
  pushTokenUnlinked?: boolean;
  tokensRevoked?: boolean;
}
const cuerpo = (res: request.Response) => res.body as Cuerpo;

let app: INestApplication<Server>;

type Metodo = 'get' | 'post';

/** Un pedido como la cuenta `como` (su token es su uid), desde su aplicación. */
function pedir(
  metodo: Metodo,
  ruta: string,
  {
    como,
    origen,
    headers = {},
    body,
  }: {
    como?: string;
    origen?: string | null;
    headers?: Record<string, string>;
    body?: object;
  } = {},
) {
  const r = request(app.getHttpServer())[metodo](`/api/v3/auth/${ruta}`);
  if (como) r.set('Authorization', `Bearer uid-${como}`);
  const rol = usuarios.find((u) => u.userId === como)?.role?.type as
    | RoleType
    | undefined;
  const cabecera =
    origen === undefined ? ((rol && ORIGEN[rol]) ?? 'panel-app') : origen;
  if (cabecera) r.set('X-Client-Source', cabecera);
  for (const [k, v] of Object.entries(headers)) r.set(k, v);
  return body ? r.send(body) : r;
}

beforeAll(async () => {
  const modulo = await Test.createTestingModule({
    imports: [
      ThrottlerModule.forRoot({ throttlers: [{ ttl: 60_000, limit: 40 }] }),
    ],
    controllers: [AuthV3Controller],
    providers: [
      {
        provide: SesionesService,
        useFactory: () =>
          new SesionesService(
            {
              transaction: (fn: never) => base.dataSource.transaction(fn),
            } as never,
            users as unknown as UsersService,
            auditoria as unknown as SesionAuditService,
            firebase as unknown as FirebaseAuthPort,
            {
              exigida: () => false,
              marcarCerradas: () => Promise.resolve(),
              marcarPendientes: () => Promise.resolve(),
            } as unknown as ControlDeSesionService,
            new EventEmitter2(),
          ),
      },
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
      { provide: IngresosFallidosService, useValue: ingresos },
      IdentidadDeSesionService,
      CONTROL_DE_SESION_INERTE,
      { provide: UserPhotoService, useValue: { firmar: jest.fn() } },
      { provide: DistributorService, useValue: distribuidoras },
      { provide: SupportSessionResolver, useValue: soporte },
      {
        provide: VetoDeClientesService,
        useValue: { estaVetado: () => Promise.resolve(false) },
      },
      {
        provide: StaffPermissionsService,
        useValue: {
          deUsuario: jest.fn(() =>
            Promise.resolve({ todos: false, rol: null, permisos: [] }),
          ),
        },
      },
      Reflector,
      // Los mismos guards globales y en el mismo orden que `AppModule`.
      { provide: APP_GUARD, useClass: AppThrottlerGuard },
      { provide: APP_GUARD, useClass: AuthGuard },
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
  // Cada caso arranca con los cupos en cero: si no, los de un caso anterior
  // del mismo usuario se sumarían y el 429 dependería del orden.
  app.get<ThrottlerStorageService>(ThrottlerStorage).storage.clear();
  base = new BaseDeSesionesFalsa();
  usuarios = cuentas();
  base.clientes.push({ userId: 'cliente', notificationToken: 'push-1' });
  correoVerificado = {};
  proveedores = {};
  inicioDeSesion = 1_800_000_000;

  firebase.verifyIdToken.mockImplementation((token: string) => {
    if (token === 'vencido') {
      return Promise.reject(
        Object.assign(new Error('Firebase ID token has expired'), {
          code: 'auth/id-token-expired',
        }),
      );
    }
    if (!token.startsWith('uid-')) {
      return Promise.reject(
        Object.assign(new Error('Decoding Firebase ID token failed'), {
          code: 'auth/argument-error',
        }),
      );
    }
    // La cuenta sin uid en la base entra con una cuenta de Firebase nueva.
    const email =
      token === 'uid-nuevo'
        ? 'sin-uid@splg.com'
        : `${token.slice('uid-'.length)}@splg.com`;
    return Promise.resolve({
      uid: token,
      sub: token,
      email,
      email_verified: correoVerificado[token] === true,
      auth_time: inicioDeSesion,
      exp: inicioDeSesion + 3600,
      firebase: {
        sign_in_provider: proveedores[token] ?? 'password',
        identities: {},
      },
      ...(proveedores[token] === 'google.com'
        ? { name: 'Ana Google', picture: 'https://fotos.test/ana.jpg' }
        : {}),
    });
  });
  firebase.revokeRefreshTokens.mockResolvedValue(undefined);
  ingresos.registrar.mockResolvedValue(undefined);

  users.findParaSesion.mockImplementation(
    (criterio: { firebaseUid?: string; email?: string }) =>
      Promise.resolve(
        usuarios.find((u) =>
          criterio.firebaseUid !== undefined
            ? u.firebaseUid === criterio.firebaseUid
            : u.email === criterio.email,
        ) ?? null,
      ),
  );
  users.vincularFirebaseUid.mockImplementation(
    (userId: string, uid: string) => {
      const cuenta = usuarios.find((u) => u.userId === userId);
      if (!cuenta || cuenta.firebaseUid) return Promise.resolve(false);
      cuenta.firebaseUid = uid;
      return Promise.resolve(true);
    },
  );
  users.marcarEmailVerificado.mockImplementation((userId: string) => {
    const cuenta = usuarios.find((u) => u.userId === userId);
    if (cuenta) cuenta.emailVerified = true;
    return Promise.resolve();
  });
  const porId = (userId: string) => usuarios.find((u) => u.userId === userId);
  users.findOne.mockImplementation((userId: string) => {
    const cuenta = porId(userId);
    return cuenta
      ? Promise.resolve(cuenta)
      : Promise.reject(new NotFoundException('Usuario no encontrado'));
  });
  users.findById.mockImplementation((userId: string) =>
    Promise.resolve(porId(userId) ?? null),
  );
  users.findOneByEmail.mockImplementation(() => {
    throw new Error('la sesión no busca por correo');
  });

  soporte.vigente.mockImplementation(() => {
    throw new Error('las rutas de la sesión no miran X-Support-Session');
  });
  distribuidoras.findBySlug.mockRejectedValue(new NotFoundException());
  distribuidoras.assertActive.mockRejectedValue(new NotFoundException());
  distribuidoras.empresaPropiaVigente.mockResolvedValue(null);
});

/** Los 401 del guard: iguales en las tres rutas. */
const RUTAS: Array<[Metodo, string]> = [
  ['get', 'me'],
  ['post', 'session'],
  ['post', 'logout'],
];

describe.each(RUTAS)('%s /api/v3/auth/%s — 401 del guard', (metodo, ruta) => {
  it('sin X-Client-Source: MISSING_CLIENT_SOURCE', async () => {
    const res = await pedir(metodo, ruta, { como: 'admin', origen: null });
    expect(res.status).toBe(401);
    expect(cuerpo(res)).toMatchObject({
      message: 'Falta el encabezado X-Client-Source o no es válido',
      code: 'MISSING_CLIENT_SOURCE',
    });
  });

  it('sin token: MISSING_TOKEN', async () => {
    const res = await pedir(metodo, ruta, { origen: 'panel-app' });
    expect(res.status).toBe(401);
    expect(cuerpo(res)).toMatchObject({
      message: 'Falta el token de acceso',
      code: 'MISSING_TOKEN',
    });
  });

  it('token vencido: el code de Firebase de siempre y authCode TOKEN_EXPIRED', async () => {
    const res = await pedir(metodo, ruta, {
      origen: 'panel-app',
      headers: { Authorization: 'Bearer vencido' },
    });
    expect(res.status).toBe(401);
    expect(cuerpo(res)).toMatchObject({
      message: 'El token venció: volvé a iniciar sesión',
      code: 'auth/id-token-expired',
      authCode: 'TOKEN_EXPIRED',
    });
  });

  it('token inválido: authCode TOKEN_INVALID', async () => {
    const res = await pedir(metodo, ruta, {
      origen: 'panel-app',
      headers: { Authorization: 'Bearer basura' },
    });
    expect(res.status).toBe(401);
    expect(cuerpo(res)).toMatchObject({
      message: 'El token es inválido: volvé a iniciar sesión',
      code: 'auth/argument-error',
      authCode: 'TOKEN_INVALID',
    });
  });

  it('el token no es de ningún usuario: USER_NOT_FOUND', async () => {
    const res = await pedir(metodo, ruta, {
      origen: 'panel-app',
      headers: { Authorization: 'Bearer uid-fantasma' },
    });
    expect(res.status).toBe(401);
    expect(cuerpo(res).code).toBe('USER_NOT_FOUND');
  });

  it('un cliente en el panel: INVALID_CLIENT_SOURCE_ROLE', async () => {
    const res = await pedir(metodo, ruta, {
      como: 'cliente',
      origen: 'panel-app',
    });
    expect(res.status).toBe(401);
    expect(cuerpo(res)).toMatchObject({
      message: 'Usuario inexistente o sin un rol válido para esta aplicación',
      code: 'INVALID_CLIENT_SOURCE_ROLE',
    });
  });

  it('un admin en la app del chofer: INVALID_CLIENT_SOURCE_ROLE', async () => {
    const res = await pedir(metodo, ruta, {
      como: 'admin',
      origen: 'driver-app',
    });
    expect(res.status).toBe(401);
    expect(cuerpo(res).code).toBe('INVALID_CLIENT_SOURCE_ROLE');
  });

  it('cuenta sin rol: USER_WITHOUT_ROLE', async () => {
    const res = await pedir(metodo, ruta, { como: 'sin-rol' });
    expect(res.status).toBe(401);
    expect(cuerpo(res).code).toBe('USER_WITHOUT_ROLE');
  });

  it('cuenta bloqueada: ACCOUNT_BLOCKED', async () => {
    const res = await pedir(metodo, ruta, { como: 'bloqueado' });
    expect(res.status).toBe(401);
    expect(cuerpo(res)).toMatchObject({
      message: 'La cuenta está bloqueada. Comuníquese con la distribuidora.',
      code: 'ACCOUNT_BLOCKED',
    });
  });

  it('admin sin distribuidora en su perfil: ADMIN_WITHOUT_DISTRIBUTOR', async () => {
    const res = await pedir(metodo, ruta, { como: 'admin-huerfano' });
    expect(res.status).toBe(401);
    expect(cuerpo(res).code).toBe('ADMIN_WITHOUT_DISTRIBUTOR');
  });

  it('cuenta sin uid y correo sin verificar: USER_NOT_FOUND, sin vincular', async () => {
    const res = await pedir(metodo, ruta, {
      origen: 'customer-app',
      headers: { Authorization: 'Bearer uid-nuevo' },
    });
    expect(res.status).toBe(401);
    expect(cuerpo(res).code).toBe('USER_NOT_FOUND');
    expect(users.vincularFirebaseUid).not.toHaveBeenCalled();
  });

  it('ningún rechazo crea una sesión ni asienta nada', async () => {
    await pedir(metodo, ruta, { como: 'bloqueado' });
    await pedir(metodo, ruta, { como: 'cliente', origen: 'panel-app' });
    expect(base.sesiones).toHaveLength(0);
    expect(auditoria.registrarIngreso).not.toHaveBeenCalled();
    expect(auditoria.registrarSalida).not.toHaveBeenCalled();
  });
});

describe.each(RUTAS)(
  '%s /api/v3/auth/%s — no es de una empresa: sin 403 por rol ni por soporte',
  (metodo, ruta) => {
    it.each(['admin', 'super', 'cliente', 'chofer'])(
      '%s entra desde su aplicación (no hay 403 por rol)',
      async (como) => {
        const res = await pedir(metodo, ruta, { como });
        expect(res.status).toBe(200);
      },
    );

    it('un super admin con una X-Support-Session que ya terminó: 200, la sesión de soporte no se mira', async () => {
      const res = await pedir(metodo, ruta, {
        como: 'super',
        headers: {
          'X-Support-Session': 'f3b0c1de-0000-4000-8000-000000000001',
        },
      });
      expect(res.status).toBe(200);
      expect(soporte.vigente).not.toHaveBeenCalled();
    });

    it('un super admin con el X-Distributor de una empresa: 200, no se mira', async () => {
      const res = await pedir(metodo, ruta, {
        como: 'super',
        headers: { 'X-Distributor': 'cualquiera' },
      });
      expect(res.status).toBe(200);
      expect(distribuidoras.empresaPropiaVigente).not.toHaveBeenCalled();
    });

    it('un cliente con un X-Distributor que ya no existe: 200, no se valida', async () => {
      const res = await pedir(metodo, ruta, {
        como: 'cliente',
        headers: { 'X-Distributor': 'distribuidora-que-no-existe' },
      });
      expect(res.status).toBe(200);
      expect(distribuidoras.findBySlug).not.toHaveBeenCalled();
    });
  },
);

describe('GET /api/v3/auth/me', () => {
  it('200: el usuario del token, con la forma de users/email/:email', async () => {
    const res = await pedir('get', 'me', { como: 'cliente' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      user_id: 'cliente',
      role_id: null,
      full_name: 'Nombre de cliente',
      selfie: null,
      photoUrl: null,
      email: 'cliente@splg.com',
      phone_number: null,
      phone_verified: false,
      email_verified: false,
      blocked: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      deletedAt: null,
      role: expect.objectContaining({ type: 'customer' }) as unknown,
      addresses: [],
      customer: expect.objectContaining({}) as unknown,
    });
    // El identificador del proveedor de identidad no sale.
    expect(JSON.stringify(res.body)).not.toContain('uid-cliente');
  });

  it.each([
    ['admin', 'admin'],
    ['super', 'super_admin'],
    ['chofer', 'delivery'],
  ])('200: %s recibe su cuenta y su rol', async (como, rol) => {
    const res = await pedir('get', 'me', { como });
    expect(res.status).toBe(200);
    expect(cuerpo(res)).toMatchObject({
      user_id: como,
      email: `${como}@splg.com`,
      role: { type: rol },
    });
  });

  it('el usuario sale del token: no hay parámetro con el que pedir el de otro', async () => {
    const res = await pedir('get', 'me?email=admin@splg.com&userId=admin', {
      como: 'cliente',
    });
    expect(res.status).toBe(200);
    expect(cuerpo(res).user_id).toBe('cliente');
    expect(users.findOne).toHaveBeenCalledWith('cliente');
  });

  it('no abre sesión ni asienta nada', async () => {
    await pedir('get', 'me', { como: 'admin' });
    expect(base.sesiones).toHaveLength(0);
    expect(auditoria.registrarIngreso).not.toHaveBeenCalled();
  });

  it('cuenta sin uid con el correo verificado: se vincula y entra', async () => {
    correoVerificado['uid-nuevo'] = true;

    const res = await pedir('get', 'me', {
      origen: 'customer-app',
      headers: { Authorization: 'Bearer uid-nuevo' },
    });

    expect(res.status).toBe(200);
    expect(cuerpo(res).user_id).toBe('sin-uid');
    expect(users.vincularFirebaseUid).toHaveBeenCalledWith(
      'sin-uid',
      'uid-nuevo',
    );
  });

  it('429: pasado el cupo general', async () => {
    const estados: number[] = [];
    for (let i = 0; i < 41; i++) {
      estados.push((await pedir('get', 'me', { como: 'cupo-me' })).status);
    }
    expect(estados.slice(0, 40).every((s) => s === 200)).toBe(true);
    expect(estados[40]).toBe(429);
  });
});

describe('POST /api/v3/auth/session', () => {
  it('200: crea la sesión del dispositivo, asienta el Ingreso y devuelve el usuario', async () => {
    const res = await pedir('post', 'session', {
      como: 'admin',
      body: { deviceId: 'navegador-0001' },
    });

    expect(res.status).toBe(200);
    expect(cuerpo(res)).toMatchObject({
      status: 'AUTHENTICATED',
      user: { user_id: 'admin', email: 'admin@splg.com' },
      session: { deviceId: 'navegador-0001', clientSource: 'panel-app' },
    });
    expect(Object.keys(cuerpo(res).session ?? {}).sort()).toEqual([
      'clientSource',
      'createdAt',
      'deviceId',
      'expiresAt',
      'lastSeenAt',
      'sessionId',
    ]);
    expect(base.sesiones).toHaveLength(1);
    expect(base.sesiones[0]).toMatchObject({
      userId: 'admin',
      authTime: new Date(1_800_000_000 * 1000),
    });
    expect(auditoria.registrarIngreso).toHaveBeenCalledTimes(1);
    expect(auditoria.registrarIngreso).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: true,
        email: 'admin@splg.com',
        canal: 'panel',
        origen: 'panel-app',
      }),
    );
  });

  it('200: el `user` es el mismo de GET me', async () => {
    const sesion = await pedir('post', 'session', { como: 'chofer' });
    const me = await pedir('get', 'me', { como: 'chofer' });
    expect(sesion.status).toBe(200);
    expect(cuerpo(sesion).user).toEqual(me.body);
  });

  it('200: la segunda llamada del mismo dispositivo reusa la sesión y no asienta otro Ingreso', async () => {
    const body = { deviceId: 'navegador-0001' };
    const primera = await pedir('post', 'session', { como: 'admin', body });
    const segunda = await pedir('post', 'session', { como: 'admin', body });

    expect(segunda.status).toBe(200);
    expect(cuerpo(segunda).session?.sessionId).toBe(
      cuerpo(primera).session?.sessionId,
    );
    expect(base.sesiones).toHaveLength(1);
    expect(auditoria.registrarIngreso).toHaveBeenCalledTimes(1);
  });

  it('200: otro inicio de sesión de Firebase en el mismo dispositivo asienta otro Ingreso sobre la misma sesión', async () => {
    const body = { deviceId: 'navegador-0001' };
    await pedir('post', 'session', { como: 'admin', body });
    inicioDeSesion += 7200;
    await pedir('post', 'session', { como: 'admin', body });

    expect(base.sesiones).toHaveLength(1);
    expect(auditoria.registrarIngreso).toHaveBeenCalledTimes(2);
  });

  it('200: otro dispositivo es otra sesión y reemplaza a la anterior (sesión única)', async () => {
    const primera = await pedir('post', 'session', {
      como: 'admin',
      body: { deviceId: 'navegador-0001' },
    });
    const segunda = await pedir('post', 'session', {
      como: 'admin',
      body: { deviceId: 'navegador-0002' },
    });
    expect(cuerpo(segunda).session?.sessionId).not.toBe(
      cuerpo(primera).session?.sessionId,
    );
    expect(base.abiertas().map((s) => s.deviceId)).toEqual(['navegador-0002']);
    expect(
      base.sesiones.find(
        (s) => s.sessionId === cuerpo(primera).session?.sessionId,
      )?.closeReason,
    ).toBe('replaced');
  });

  it('200: sin cuerpo ni deviceId, una sesión por usuario y aplicación', async () => {
    const a = await pedir('post', 'session', { como: 'cliente' });
    const b = await pedir('post', 'session', { como: 'cliente', body: {} });

    expect(a.status).toBe(200);
    expect(cuerpo(a).session?.deviceId).toBeNull();
    expect(cuerpo(b).session?.sessionId).toBe(cuerpo(a).session?.sessionId);
    expect(base.sesiones).toHaveLength(1);
  });

  it('200: la app del chofer (`driver-app`) queda como `delivery-app`, canal app', async () => {
    const res = await pedir('post', 'session', { como: 'chofer' });
    expect(cuerpo(res).session?.clientSource).toBe('delivery-app');
    expect(auditoria.registrarIngreso).toHaveBeenCalledWith(
      expect.objectContaining({ canal: 'app', origen: 'delivery-app' }),
    );
  });

  it('200: sincroniza email_verified cuando el token lo trae verificado', async () => {
    correoVerificado['uid-cliente'] = true;

    const res = await pedir('post', 'session', { como: 'cliente' });

    expect(users.marcarEmailVerificado).toHaveBeenCalledWith('cliente');
    expect(cuerpo(res).user?.email_verified).toBe(true);
  });

  it('200: el token verificado trae otro correo que la base: no marca verificado el de la base', async () => {
    correoVerificado['uid-cliente'] = true;
    const cliente = usuarios.find((u) => u.userId === 'cliente');
    if (cliente) cliente.email = 'correo-anterior@splg.com';

    const res = await pedir('post', 'session', { como: 'cliente' });

    expect(res.status).toBe(200);
    expect(users.marcarEmailVerificado).not.toHaveBeenCalled();
  });

  it('200: con el correo sin verificar no toca email_verified', async () => {
    const res = await pedir('post', 'session', { como: 'cliente' });
    expect(users.marcarEmailVerificado).not.toHaveBeenCalled();
    expect(cuerpo(res).user?.email_verified).toBe(false);
  });

  it('200: un super admin en modo soporte abre su sesión (no es una escritura de soporte)', async () => {
    const res = await pedir('post', 'session', {
      como: 'super',
      headers: { 'X-Support-Session': 'f3b0c1de-0000-4000-8000-000000000001' },
    });
    expect(res.status).toBe(200);
    expect(base.sesiones).toHaveLength(1);
  });

  it.each([
    ['muy corto', { deviceId: 'abc' }],
    ['muy largo', { deviceId: 'a'.repeat(129) }],
    ['con caracteres que no van', { deviceId: 'navegador 0001; drop' }],
    ['que no es texto', { deviceId: 12345678 }],
    ['vacío', { deviceId: '' }],
  ])('400: deviceId %s', async (_caso, body) => {
    const res = await pedir('post', 'session', { como: 'admin', body });
    expect(res.status).toBe(400);
    expect(base.sesiones).toHaveLength(0);
    expect(auditoria.registrarIngreso).not.toHaveBeenCalled();
  });

  it('400: un campo que no existe (no se puede mandar el usuario por el cuerpo)', async () => {
    const res = await pedir('post', 'session', {
      como: 'cliente',
      body: { userId: 'admin', email: 'admin@splg.com' },
    });
    expect(res.status).toBe(400);
    expect(base.sesiones).toHaveLength(0);
  });

  it('429: pasado el cupo de 20 por minuto', async () => {
    const estados: number[] = [];
    for (let i = 0; i < 21; i++) {
      estados.push(
        (await pedir('post', 'session', { como: 'cupo-session' })).status,
      );
    }
    expect(estados.slice(0, 20).every((s) => s === 200)).toBe(true);
    expect(estados[20]).toBe(429);
    // Las 20 que pasaron reusaron una sola sesión.
    expect(base.sesiones).toHaveLength(1);
  });
});

describe('POST /api/v3/auth/logout', () => {
  const body = { deviceId: 'navegador-0001' };

  /** Otra sesión abierta de la misma cuenta, como las de antes de la sesión única. */
  const sembrarOtra = (userId: string, deviceId: string) => {
    const [modelo] = base.abiertas();
    base.sesiones.push({
      ...modelo,
      userId,
      deviceId,
      sessionId: `otra-${deviceId}`,
    });
  };

  it('200: cierra la sesión del dispositivo y asienta la Salida', async () => {
    await pedir('post', 'session', { como: 'admin', body });
    sembrarOtra('admin', 'navegador-0002');

    const res = await pedir('post', 'logout', { como: 'admin', body });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      closedSessions: 1,
      pushTokenUnlinked: false,
      tokensRevoked: false,
    });
    expect(base.abiertas().map((s) => s.deviceId)).toEqual(['navegador-0002']);
    expect(auditoria.registrarSalida).toHaveBeenCalledTimes(1);
    expect(auditoria.registrarSalida).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'admin',
        email: 'admin@splg.com',
        canal: 'panel',
        todosLosDispositivos: false,
      }),
    );
    expect(firebase.revokeRefreshTokens).not.toHaveBeenCalled();
  });

  it('200: es idempotente (la segunda vez no cierra ni asienta nada)', async () => {
    await pedir('post', 'session', { como: 'admin', body });
    await pedir('post', 'logout', { como: 'admin', body });

    const res = await pedir('post', 'logout', { como: 'admin', body });

    expect(res.status).toBe(200);
    expect(cuerpo(res).closedSessions).toBe(0);
    expect(auditoria.registrarSalida).toHaveBeenCalledTimes(1);
  });

  it('200: no cierra la sesión de otra cuenta aunque use el mismo deviceId', async () => {
    await pedir('post', 'session', { como: 'admin', body });

    const res = await pedir('post', 'logout', { como: 'super', body });

    expect(cuerpo(res).closedSessions).toBe(0);
    expect(base.abiertas()).toHaveLength(1);
  });

  it('200: entrar de nuevo después de salir abre otra sesión', async () => {
    const primera = await pedir('post', 'session', { como: 'admin', body });
    await pedir('post', 'logout', { como: 'admin', body });
    const segunda = await pedir('post', 'session', { como: 'admin', body });

    expect(cuerpo(segunda).session?.sessionId).not.toBe(
      cuerpo(primera).session?.sessionId,
    );
    expect(auditoria.registrarIngreso).toHaveBeenCalledTimes(2);
  });

  it('200: desvincula el token de push si es el del dispositivo', async () => {
    const res = await pedir('post', 'logout', {
      como: 'cliente',
      body: { notificationToken: 'push-1' },
    });

    expect(res.status).toBe(200);
    expect(cuerpo(res).pushTokenUnlinked).toBe(true);
    expect(base.clientes[0].notificationToken).toBeNull();
  });

  it('200: el token de push de otro dispositivo no se toca', async () => {
    const res = await pedir('post', 'logout', {
      como: 'cliente',
      body: { notificationToken: 'push-de-otro-telefono' },
    });

    expect(cuerpo(res).pushTokenUnlinked).toBe(false);
    expect(base.clientes[0].notificationToken).toBe('push-1');
  });

  it('200: revokeAll cierra todas las sesiones de la cuenta y revoca sus refresh tokens', async () => {
    await pedir('post', 'session', { como: 'admin', body });
    sembrarOtra('admin', 'navegador-0002');
    await pedir('post', 'session', { como: 'super', body });

    const res = await pedir('post', 'logout', {
      como: 'admin',
      body: { ...body, revokeAll: true },
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      closedSessions: 2,
      pushTokenUnlinked: false,
      tokensRevoked: true,
    });
    expect(base.abiertas().map((s) => s.userId)).toEqual(['super']);
    expect(firebase.revokeRefreshTokens).toHaveBeenCalledTimes(1);
    expect(firebase.revokeRefreshTokens).toHaveBeenCalledWith('uid-admin');
    expect(auditoria.registrarSalida).toHaveBeenCalledWith(
      expect.objectContaining({ todosLosDispositivos: true }),
    );
  });

  it('200: un super admin en modo soporte puede salir (no es una escritura de soporte)', async () => {
    await pedir('post', 'session', { como: 'super', body });

    const res = await pedir('post', 'logout', {
      como: 'super',
      body,
      headers: { 'X-Support-Session': 'f3b0c1de-0000-4000-8000-000000000001' },
    });

    expect(res.status).toBe(200);
    expect(cuerpo(res).closedSessions).toBe(1);
  });

  it.each([
    ['deviceId muy corto', { deviceId: 'abc' }],
    ['revokeAll que no es booleano', { revokeAll: 'true' }],
    ['notificationToken vacío', { notificationToken: '' }],
    ['notificationToken que no es texto', { notificationToken: 7 }],
    ['un campo que no existe', { userId: 'admin' }],
  ])('400: %s', async (_caso, cuerpoInvalido) => {
    await pedir('post', 'session', { como: 'admin' });

    const res = await pedir('post', 'logout', {
      como: 'admin',
      body: cuerpoInvalido,
    });

    expect(res.status).toBe(400);
    expect(base.abiertas()).toHaveLength(1);
    expect(auditoria.registrarSalida).not.toHaveBeenCalled();
    expect(firebase.revokeRefreshTokens).not.toHaveBeenCalled();
  });

  it('503: revokeAll con el proveedor de acceso caído; las sesiones quedan cerradas y se puede reintentar', async () => {
    await pedir('post', 'session', { como: 'admin', body });
    firebase.revokeRefreshTokens.mockRejectedValueOnce(new Error('timeout'));

    const res = await pedir('post', 'logout', {
      como: 'admin',
      body: { ...body, revokeAll: true },
    });

    expect(res.status).toBe(503);
    expect(String(cuerpo(res).message)).toContain('probá de nuevo');
    expect(base.abiertas()).toHaveLength(0);

    const reintento = await pedir('post', 'logout', {
      como: 'admin',
      body: { ...body, revokeAll: true },
    });
    expect(reintento.status).toBe(200);
    expect(cuerpo(reintento)).toMatchObject({
      closedSessions: 0,
      tokensRevoked: true,
    });
  });

  it('429: pasado el cupo de 20 por minuto', async () => {
    const estados: number[] = [];
    for (let i = 0; i < 21; i++) {
      estados.push(
        (await pedir('post', 'logout', { como: 'cupo-logout' })).status,
      );
    }
    expect(estados.slice(0, 20).every((s) => s === 200)).toBe(true);
    expect(estados[20]).toBe(429);
  });
});

describe('ingreso con Google sin cuenta en la base (ONBOARDING_REQUIRED)', () => {
  const google = (uid: string, verificado = true) => {
    proveedores[uid] = 'google.com';
    correoVerificado[uid] = verificado;
    return { headers: { Authorization: `Bearer ${uid}` } };
  };

  it('session con token de Google, app de clientes y sin cuenta: 200 ONBOARDING_REQUIRED con los datos del token', async () => {
    const res = await pedir('post', 'session', {
      origen: 'customer-app',
      ...google('uid-ana'),
    });
    expect(res.status).toBe(200);
    expect(cuerpo(res)).toEqual({
      status: 'ONBOARDING_REQUIRED',
      user: null,
      session: null,
      profile: {
        email: 'ana@splg.com',
        fullName: 'Ana Google',
        photoUrl: 'https://fotos.test/ana.jpg',
      },
    });
  });

  it('no abre sesión ni asienta ingreso', async () => {
    await pedir('post', 'session', {
      origen: 'customer-app',
      ...google('uid-ana'),
    });
    expect(base.sesiones).toHaveLength(0);
    expect(auditoria.registrarIngreso).not.toHaveBeenCalled();
  });

  it('con cuenta en la base: AUTHENTICATED como siempre', async () => {
    proveedores['uid-cliente'] = 'google.com';
    const res = await pedir('post', 'session', {
      como: 'cliente',
      origen: 'customer-app',
    });
    expect(res.status).toBe(200);
    expect(cuerpo(res).status).toBe('AUTHENTICATED');
    expect(cuerpo(res).user?.user_id).toBe('cliente');
    expect(cuerpo(res).session).not.toBeNull();
  });

  it('el correo existe con otro uid (cuenta con clave): sigue sin identidad y no se vincula', async () => {
    // `cliente@splg.com` ya tiene uid propio: el token de Google con ese correo
    // no es de esa cuenta.
    const verifyPrevio = firebase.verifyIdToken.getMockImplementation();
    firebase.verifyIdToken.mockImplementation(async (token: string) => ({
      ...(await (verifyPrevio as (t: string) => Promise<object>)(token)),
      uid: 'uid-google-de-cliente',
      email: 'cliente@splg.com',
      email_verified: true,
    }));
    proveedores['uid-google-otro'] = 'google.com';
    const res = await pedir('post', 'session', {
      origen: 'customer-app',
      headers: { Authorization: 'Bearer uid-google-otro' },
    });
    expect(res.status).toBe(200);
    expect(cuerpo(res).status).toBe('ONBOARDING_REQUIRED');
    expect(users.vincularFirebaseUid).not.toHaveBeenCalled();
  });

  it('token de Google pero desde el panel: 401 USER_NOT_FOUND', async () => {
    const res = await pedir('post', 'session', {
      origen: 'panel-app',
      ...google('uid-ana'),
    });
    expect(res.status).toBe(401);
    expect(cuerpo(res).code).toBe('USER_NOT_FOUND');
  });

  it('token de Google desde la app del chofer: 401 USER_NOT_FOUND', async () => {
    const res = await pedir('post', 'session', {
      origen: 'driver-app',
      ...google('uid-ana'),
    });
    expect(res.status).toBe(401);
    expect(cuerpo(res).code).toBe('USER_NOT_FOUND');
  });

  it('token de correo y clave sin cuenta, desde la app de clientes: 401 USER_NOT_FOUND', async () => {
    const res = await pedir('post', 'session', {
      origen: 'customer-app',
      headers: { Authorization: 'Bearer uid-fantasma' },
    });
    expect(res.status).toBe(401);
    expect(cuerpo(res).code).toBe('USER_NOT_FOUND');
  });

  it.each([
    ['get', 'me'],
    ['post', 'logout'],
  ] as Array<[Metodo, string]>)(
    '%s /%s: ninguna otra ruta acepta un token sin usuario (401 USER_NOT_FOUND)',
    async (metodo, ruta) => {
      const res = await pedir(metodo, ruta, {
        origen: 'customer-app',
        ...google('uid-ana'),
      });
      expect(res.status).toBe(401);
      expect(cuerpo(res).code).toBe('USER_NOT_FOUND');
    },
  );
});

describe('POST /api/v3/auth/session — los rechazos quedan como «Ingreso fallido»', () => {
  it.each([
    ['cuenta bloqueada', 'bloqueado', undefined, 'ACCOUNT_BLOCKED'],
    ['cuenta sin rol', 'sin-rol', undefined, 'USER_WITHOUT_ROLE'],
    [
      'admin sin distribuidora',
      'admin-huerfano',
      undefined,
      'ADMIN_WITHOUT_DISTRIBUTOR',
    ],
    [
      'un cliente en el panel',
      'cliente',
      'panel-app',
      'INVALID_CLIENT_SOURCE_ROLE',
    ],
    [
      'un admin en la app del chofer',
      'admin',
      'driver-app',
      'INVALID_CLIENT_SOURCE_ROLE',
    ],
  ])('%s: 401 y asienta %s', async (_caso, como, origen, code) => {
    const res = await pedir('post', 'session', { como, origen });
    expect(res.status).toBe(401);
    expect(cuerpo(res).code).toBe(code);
    expect(ingresos.registrar).toHaveBeenCalledTimes(1);
    expect(ingresos.registrar).toHaveBeenCalledWith(
      expect.objectContaining({ email: `${como}@splg.com`, code }),
    );
    expect(base.sesiones).toHaveLength(0);
  });

  it('el token de nadie (USER_NOT_FOUND) lo asienta el controlador con el correo del token', async () => {
    const res = await pedir('post', 'session', {
      origen: 'panel-app',
      headers: { Authorization: 'Bearer uid-fantasma' },
    });
    expect(res.status).toBe(401);
    expect(ingresos.registrar).toHaveBeenCalledTimes(1);
    expect(ingresos.registrar).toHaveBeenCalledWith({
      email: 'fantasma@splg.com',
      code: 'USER_NOT_FOUND',
      origen: 'panel-app',
      ip: expect.anything() as unknown,
    });
  });

  it('lo asentado no lleva el token ni nada más que el correo, el motivo, el origen y la IP', async () => {
    await pedir('post', 'session', { como: 'bloqueado' });
    const [rechazo] = ingresos.registrar.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(Object.keys(rechazo).sort()).toEqual([
      'code',
      'email',
      'ip',
      'origen',
    ]);
    expect(JSON.stringify(rechazo)).not.toContain('uid-bloqueado');
  });

  it.each([
    ['sin token', {}, 'MISSING_TOKEN'],
    [
      'token vencido',
      { headers: { Authorization: 'Bearer vencido' } },
      'auth/id-token-expired',
    ],
    [
      'token inválido',
      { headers: { Authorization: 'Bearer basura' } },
      'auth/argument-error',
    ],
  ])(
    '%s: 401 y no se asienta (no hay a quién atribuirlo)',
    async (_c, extra, code) => {
      const res = await pedir('post', 'session', {
        origen: 'panel-app',
        ...extra,
      });
      expect(res.status).toBe(401);
      expect(cuerpo(res).code).toBe(code);
      expect(ingresos.registrar).not.toHaveBeenCalled();
    },
  );

  it('sin X-Client-Source y con un token de una cuenta: MISSING_CLIENT_SOURCE asentado, sin origen', async () => {
    const res = await pedir('post', 'session', {
      como: 'bloqueado',
      origen: null,
    });
    expect(res.status).toBe(401);
    expect(cuerpo(res).code).toBe('MISSING_CLIENT_SOURCE');
    expect(ingresos.registrar).toHaveBeenCalledWith({
      email: 'bloqueado@splg.com',
      code: 'MISSING_CLIENT_SOURCE',
      origen: null,
      ip: expect.anything() as unknown,
    });
  });

  it('con un X-Client-Source inválido el valor crudo no se guarda', async () => {
    const res = await pedir('post', 'session', {
      como: 'cliente',
      origen: 'x-raro-<script>',
    });
    expect(res.status).toBe(401);
    expect(JSON.stringify(ingresos.registrar.mock.calls)).not.toContain(
      'x-raro',
    );
  });

  it('get me y post logout sin X-Client-Source: no se asienta ni se verifica el token', async () => {
    firebase.verifyIdToken.mockClear();
    await pedir('get', 'me', { como: 'cliente', origen: null });
    await pedir('post', 'logout', { como: 'cliente', origen: null });
    expect(ingresos.registrar).not.toHaveBeenCalled();
    expect(firebase.verifyIdToken).not.toHaveBeenCalled();
  });

  it('un ingreso correcto y el alta pendiente con Google no son ingresos fallidos', async () => {
    await pedir('post', 'session', { como: 'cliente' });
    proveedores['uid-ana'] = 'google.com';
    const res = await pedir('post', 'session', {
      origen: 'customer-app',
      headers: { Authorization: 'Bearer uid-ana' },
    });
    expect(cuerpo(res).status).toBe('ONBOARDING_REQUIRED');
    expect(ingresos.registrar).not.toHaveBeenCalled();
  });

  it.each([
    ['get', 'me'],
    ['post', 'logout'],
  ] as Array<[Metodo, string]>)(
    '%s /%s: sus 401 no son ingresos (no se asientan)',
    async (metodo, ruta) => {
      await pedir(metodo, ruta, { como: 'bloqueado' });
      await pedir(metodo, ruta, { como: 'cliente', origen: 'panel-app' });
      expect(ingresos.registrar).not.toHaveBeenCalled();
    },
  );
});
