import {
  NotFoundException,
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
import type { Server } from 'http';
import request from 'supertest';
import { DataSource, FindOperator } from 'typeorm';
import { AdminService } from '../admin/admin.service';
import { PermissionGuard } from '../admin/guards/permission.guard';
import { StaffPermissionsService } from '../admin/staff-permissions.service';
import { AuthService } from '../auth/auth.service';
import { AuthGuard } from '../auth/guards/jwt-auth.guard';
import { IdentidadDeSesionService } from '../auth/identidad/identidad-de-sesion.service';
import { CONTROL_DE_SESION_INERTE } from '../auth/testing/control-de-sesion-inerte';
import { RoleType } from '../common/constants/role-type.enum';
import { GlobalExceptionFilter } from '../common/filters/global-exception.filter';
import { AlcanceGuard } from '../common/guards/alcance.guard';
import {
  AppThrottlerGuard,
  THROTTLER_ALTA_POR_IP,
  esAltaDeCuenta,
} from '../common/guards/app-throttler.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { crearValidationPipe } from '../common/validation/validation-pipe';
import { IngresosFallidosService } from '../auth/sesion/ingresos-fallidos.service';
import { VetoDeClientesService } from '../customer/veto/veto-de-clientes.service';
import { CustomersService } from '../customer/customer.service';
import { DeliveryService } from '../delivery/delivery.service';
import { DistributorService } from '../distributor/distributor.service';
import { EmployeeService } from '../employee/employee.service';
import { FirebaseAuthPort } from '../firebase/ports/firebase-auth.port';
import { TopesDelPlanService } from '../platform/access/topes-del-plan.service';
import { EmailService } from '../email/email.service';
import { ConsumptionService } from '../repurchase/consumption.service';
import { RoleService } from '../role/role.service';
import { StaffRoleService } from '../admin/staff-role.service';
import { SupportSessionResolver } from '../support/application/support-session.resolver';
import { User } from '../users/entities/user.entity';
import { UsersService } from '../users/users.service';
import { ConsentimientoService } from './consentimiento/consentimiento.service';
import { RegistroV3Controller } from './registro-v3.controller';
import { RegistroService } from './registro.service';

/**
 * Matriz HTTP de `POST /v3/auth/registro/google`: la pila real (guards globales
 * en el orden de `AppModule`, validación, filtro de excepciones, versionado,
 * cupo), el `AuthService` y la regla de identidad reales y el `RegistroService`
 * real sobre una base en memoria con transacciones (rollback incluido), el lock
 * por `uid` y las restricciones únicas de `user`. Firebase está doblado: el
 * token de prueba ES el uid.
 */

interface Fila {
  userId: string;
  email: string;
  phoneNumber: string;
  firebaseUid?: string;
  fullName: string;
  emailVerified: boolean;
  blocked: boolean;
  deleted?: boolean;
  role?: { roleId: string; type: RoleType };
}

interface Cuenta {
  uid: string;
  proveedor: string;
  email: string;
  verificado: boolean;
  nombre?: string;
}

const CONSENTIMIENTO = {
  acceptedTerms: true,
  termsVersion: '2026-11-17',
  acceptedPrivacy: true,
  privacyVersion: '2026-11-17',
};
const CUERPO = { phone_number: '+5493764000111', ...CONSENTIMIENTO };

let app: INestApplication<Server>;
let filas: Fila[];
let cuentas: Record<string, Cuenta>;
let consentimientosGuardados: Array<{ manager: unknown; userId: string }>;
let perfiles: string[];
let siguienteId: number;
let fallarElConsentimiento: boolean;
/** Los chequeos no ven las filas existentes: sólo las restricciones únicas frenan. */
let chequeosCiegos: boolean;
/** Cuántos pedidos llegaron a la creación de la fila (para probar la carrera). */
let cerrojos: Map<string, Promise<void>>;

const correos = {
  sendWelcomeEmail: jest.fn(),
  sendVerificationEmail: jest.fn(),
};

const firebase = {
  verifyIdToken: jest.fn(),
  createUserSafe: jest.fn(),
  createUser: jest.fn(),
};
const eventos = { emit: jest.fn() };
const pausa = () => new Promise<void>((r) => setImmediate(r));

const coincideEmail = (donde: unknown, email: string): boolean => {
  const operador = donde as FindOperator<string>;
  return operador.objectLiteralParameters?.email === email.toLowerCase();
};

/** El repositorio de `user` de la base en memoria (las lecturas ceden el turno, como una consulta). */
const repositorioDeUsuarios = {
  async findOne({ where }: { where: Record<string, unknown> }) {
    await pausa();
    if (chequeosCiegos) return null;
    return (
      filas.find((f) => {
        if (typeof where.firebaseUid === 'string') {
          return f.firebaseUid === where.firebaseUid;
        }
        if (where.email) return coincideEmail(where.email, f.email);
        if (typeof where.phoneNumber === 'string') {
          return f.phoneNumber === where.phoneNumber;
        }
        return false;
      }) ?? null
    );
  },
  update(donde: { userId: string }, cambios: Partial<Fila>) {
    const fila = filas.find((f) => f.userId === donde.userId);
    if (fila) Object.assign(fila, cambios);
    return Promise.resolve({ affected: fila ? 1 : 0 });
  },
};

interface Tx {
  getRepository: () => typeof repositorioDeUsuarios;
  query: (sql: string, params: [string]) => Promise<void>;
  deshacer: Array<() => void>;
}

const manager = (
  liberar: Array<() => void>,
  deshacer: Array<() => void>,
): Tx => ({
  deshacer,
  getRepository: () => repositorioDeUsuarios,
  /** `pg_advisory_xact_lock`: un lock por clave que se suelta al terminar la transacción. */
  async query(_sql: string, [clave]: [string]) {
    while (cerrojos.has(clave)) await cerrojos.get(clave);
    let soltar!: () => void;
    cerrojos.set(
      clave,
      new Promise<void>((r) => {
        soltar = r;
      }),
    );
    liberar.push(() => {
      cerrojos.delete(clave);
      soltar();
    });
  },
});

const dataSource = {
  async transaction<T>(fn: (m: Tx) => Promise<T>) {
    const liberar: Array<() => void> = [];
    const deshacer: Array<() => void> = [];
    try {
      return await fn(manager(liberar, deshacer));
    } catch (error) {
      // El rollback deshace sólo lo que escribió esta transacción.
      deshacer.reverse().forEach((d) => d());
      throw error;
    } finally {
      liberar.forEach((l) => l());
    }
  },
};

/** Las restricciones únicas de `user` (uid, correo en minúsculas, teléfono). */
function insertar(datos: {
  email: string;
  fullName: string;
  phoneNumber: string;
  firebaseUid: string;
  roleId: string;
}): Fila {
  const unico = (constraint: string) =>
    Object.assign(new Error('duplicate key'), {
      code: '23505',
      constraint,
    });
  if (filas.some((f) => f.firebaseUid === datos.firebaseUid)) {
    throw unico('UQ_40fe3048b17f675b652c1999270');
  }
  if (filas.some((f) => f.email.toLowerCase() === datos.email.toLowerCase())) {
    throw unico('UQ_user_email_minusculas');
  }
  if (filas.some((f) => f.phoneNumber === datos.phoneNumber)) {
    throw unico('UQ_01eea41349b6c9275aec646eee0');
  }
  const fila: Fila = {
    userId: `u${siguienteId++}`,
    email: datos.email,
    phoneNumber: datos.phoneNumber,
    firebaseUid: datos.firebaseUid,
    fullName: datos.fullName,
    emailVerified: false,
    blocked: false,
    role: { roleId: datos.roleId, type: RoleType.CUSTOMER },
  };
  filas.push(fila);
  return fila;
}

const usuarios = {
  crearEnTransaccion: jest.fn(async (m: Tx, datos: never) => {
    await pausa();
    const fila = insertar(datos);
    m.deshacer.push(() => {
      filas = filas.filter((f) => f !== fila);
    });
    return fila as unknown as User;
  }),
  findOne: jest.fn((userId: string) => {
    const fila = filas.find((f) => f.userId === userId);
    return fila
      ? Promise.resolve({
          ...fila,
          createdAt: new Date('2026-01-01T00:00:00Z'),
        } as unknown as User)
      : Promise.reject(new NotFoundException());
  }),
  findParaSesion: jest.fn(
    (criterio: { firebaseUid?: string; email?: string }) =>
      Promise.resolve(
        (filas.find((f) =>
          criterio.firebaseUid !== undefined
            ? f.firebaseUid === criterio.firebaseUid
            : f.email === criterio.email,
        ) ?? null) as unknown as User | null,
      ),
  ),
  vincularFirebaseUid: jest.fn(() => Promise.resolve(false)),
};

const consentimientos = new ConsentimientoService({
  get: () => ({ termsVersion: '2026-11-17', privacyVersion: '2026-11-17' }),
} as unknown as ConfigService);

type Pedido = {
  token?: string;
  origen?: string | null;
  body?: object;
};

function registrar({
  token,
  origen = 'customer-app',
  body = CUERPO,
}: Pedido = {}) {
  const r = request(app.getHttpServer()).post('/api/v3/auth/registro/google');
  if (token) r.set('Authorization', `Bearer ${token}`);
  if (origen) r.set('X-Client-Source', origen);
  return r.send(body);
}

function google(uid: string, extra: Partial<Cuenta> = {}): string {
  cuentas[uid] = {
    uid,
    proveedor: 'google.com',
    email: `${uid}@gmail.com`,
    verificado: true,
    nombre: 'Ana Google',
    ...extra,
  };
  return uid;
}

function conClave(uid: string, extra: Partial<Cuenta> = {}): string {
  cuentas[uid] = {
    uid,
    proveedor: 'password',
    email: `${uid}@splg.com`,
    verificado: false,
    ...extra,
  };
  return uid;
}

interface Cuerpo {
  code?: string;
  message?: string | string[];
  currentVersion?: string;
  email?: string;
  user_id?: string;
  full_name?: string;
  email_verified?: boolean;
}
const cuerpo = (res: request.Response) => res.body as Cuerpo;

beforeAll(async () => {
  const modulo = await Test.createTestingModule({
    imports: [
      ThrottlerModule.forRoot({
        throttlers: [
          { ttl: 60_000, limit: 1000 },
          // El mismo cupo por IP que declara `AppModule` para esta ruta.
          {
            name: THROTTLER_ALTA_POR_IP,
            ttl: 60_000,
            limit: 10,
            skipIf: (context) => !esAltaDeCuenta(context),
          },
        ],
      }),
    ],
    controllers: [RegistroV3Controller],
    providers: [
      RegistroService,
      {
        provide: AuthService,
        useFactory: () =>
          new AuthService(
            { get: () => undefined } as unknown as ConfigService,
            usuarios as unknown as UsersService,
            firebase as unknown as FirebaseAuthPort,
          ),
      },
      { provide: DataSource, useValue: dataSource },
      { provide: FirebaseAuthPort, useValue: firebase },
      { provide: UsersService, useValue: usuarios },
      {
        provide: RoleService,
        useValue: {
          findByType: (type: string) =>
            Promise.resolve({ roleId: `rol-${type}`, type }),
        },
      },
      {
        provide: CustomersService,
        useValue: {
          crearPerfil: jest.fn((m: Tx, userId: string) => {
            perfiles.push(userId);
            m.deshacer.push(() => {
              perfiles = perfiles.filter((p) => p !== userId);
            });
            return Promise.resolve();
          }),
        },
      },
      { provide: DeliveryService, useValue: {} },
      { provide: AdminService, useValue: {} },
      { provide: StaffRoleService, useValue: {} },
      { provide: DistributorService, useValue: { assertActive: jest.fn() } },
      { provide: EmployeeService, useValue: {} },
      { provide: EventEmitter2, useValue: eventos },
      {
        provide: ConsumptionService,
        useValue: { calcularDeclaracion: jest.fn() },
      },
      {
        provide: ConsentimientoService,
        useValue: {
          resolver: consentimientos.resolver.bind(consentimientos),
          vigentes: consentimientos.vigentes.bind(consentimientos),
          registrar: jest.fn((m: Tx, userId: string): Promise<void> => {
            if (fallarElConsentimiento) {
              return Promise.reject(new Error('se cayó la base'));
            }
            const asiento = { manager: m, userId };
            consentimientosGuardados.push(asiento);
            m.deshacer.push(() => {
              consentimientosGuardados = consentimientosGuardados.filter(
                (c) => c !== asiento,
              );
            });
            return Promise.resolve();
          }),
        },
      },
      { provide: TopesDelPlanService, useValue: {} },
      { provide: EmailService, useValue: correos },
      IdentidadDeSesionService,
      CONTROL_DE_SESION_INERTE,
      { provide: SupportSessionResolver, useValue: { vigente: jest.fn() } },
      {
        provide: IngresosFallidosService,
        useValue: { registrar: jest.fn() },
      },
      {
        provide: VetoDeClientesService,
        useValue: { estaVetado: () => Promise.resolve(false) },
      },
      {
        provide: StaffPermissionsService,
        useValue: { deUsuario: jest.fn() },
      },
      Reflector,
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
  app.get<ThrottlerStorageService>(ThrottlerStorage).storage.clear();
  filas = [];
  perfiles = [];
  consentimientosGuardados = [];
  cuentas = {};
  siguienteId = 1;
  fallarElConsentimiento = false;
  chequeosCiegos = false;
  cerrojos = new Map();

  firebase.verifyIdToken.mockImplementation((token: string) => {
    if (token === 'vencido') {
      return Promise.reject(
        Object.assign(new Error('Firebase ID token has expired'), {
          code: 'auth/id-token-expired',
        }),
      );
    }
    const cuenta = cuentas[token];
    if (!cuenta) {
      return Promise.reject(
        Object.assign(new Error('Decoding Firebase ID token failed'), {
          code: 'auth/argument-error',
        }),
      );
    }
    return Promise.resolve({
      uid: cuenta.uid,
      sub: cuenta.uid,
      email: cuenta.email,
      email_verified: cuenta.verificado,
      name: cuenta.nombre,
      picture: 'https://fotos.test/x.jpg',
      auth_time: 1_800_000_000,
      exp: 1_800_003_600,
      firebase: { sign_in_provider: cuenta.proveedor, identities: {} },
    });
  });
});

const existente = (datos: Partial<Fila>): Fila => {
  const fila: Fila = {
    userId: `e${filas.length + 100}`,
    email: 'otro@splg.com',
    phoneNumber: '+5493764999999',
    fullName: 'Otro',
    emailVerified: true,
    blocked: false,
    role: { roleId: 'rol-customer', type: RoleType.CUSTOMER },
    ...datos,
  };
  filas.push(fila);
  return fila;
};

describe('POST /v3/auth/registro/google', () => {
  describe('201', () => {
    it('crea el cliente con el uid y el correo del token, el perfil y el consentimiento en la misma transacción', async () => {
      const token = google('uid-ana', { email: 'Ana@Gmail.com' });
      const res = await registrar({ token });

      expect(res.status).toBe(201);
      expect(cuerpo(res)).toMatchObject({
        email: 'ana@gmail.com',
        full_name: 'Ana Google',
        email_verified: true,
      });
      expect(filas).toHaveLength(1);
      expect(filas[0]).toMatchObject({
        firebaseUid: 'uid-ana',
        email: 'ana@gmail.com',
        phoneNumber: '+5493764000111',
        emailVerified: true,
      });
      expect(perfiles).toEqual([filas[0].userId]);
      expect(consentimientosGuardados).toHaveLength(1);
      expect(consentimientosGuardados[0].userId).toBe(filas[0].userId);
    });

    it('no crea la cuenta en Firebase ni publica el alta (sin correo de verificación)', async () => {
      await registrar({ token: google('uid-ana') });
      expect(firebase.createUserSafe).not.toHaveBeenCalled();
      expect(firebase.createUser).not.toHaveBeenCalled();
      expect(eventos.emit).not.toHaveBeenCalled();
      expect(correos.sendWelcomeEmail).not.toHaveBeenCalled();
      expect(correos.sendVerificationEmail).not.toHaveBeenCalled();
    });

    it('el nombre del cuerpo gana sobre el del token', async () => {
      const res = await registrar({
        token: google('uid-ana'),
        body: { ...CUERPO, full_name: 'Ana María Pérez' },
      });
      expect(res.status).toBe(201);
      expect(filas[0].fullName).toBe('Ana María Pérez');
    });

    it('email_verified queda en false si el token no trae el correo verificado', async () => {
      const res = await registrar({
        token: google('uid-ana', { verificado: false }),
      });
      expect(res.status).toBe(201);
      expect(filas[0].emailVerified).toBe(false);
    });

    it('después del alta, session ya encuentra la cuenta por el uid', async () => {
      const token = google('uid-ana');
      await registrar({ token });
      const dado = await usuarios.findParaSesion({ firebaseUid: 'uid-ana' });
      expect(dado?.userId).toBe(filas[0].userId);
    });
  });

  describe('400', () => {
    it.each([
      ['sin teléfono', { ...CONSENTIMIENTO }],
      ['teléfono que no es E.164', { ...CUERPO, phone_number: '3764000111' }],
      ['ubicación inválida', { ...CUERPO, lat_lang: 'aca' }],
      ['correo en el cuerpo (sale del token)', { ...CUERPO, email: 'x@y.com' }],
      ['contraseña en el cuerpo', { ...CUERPO, password: 'Ejemplo2026x' }],
      ['rol en el cuerpo', { ...CUERPO, rol: 'admin' }],
      ['uid en el cuerpo', { ...CUERPO, firebase_uid: 'otro' }],
      ['nombre de un carácter', { ...CUERPO, full_name: 'A' }],
      ['consumo que no es un objeto', { ...CUERPO, consumption: 'mucho' }],
    ])('%s: no crea nada', async (_caso, body) => {
      const res = await registrar({ token: google('uid-ana'), body });
      expect(res.status).toBe(400);
      expect(filas).toHaveLength(0);
    });

    it('sin nombre en el cuerpo ni en el token: FULL_NAME_REQUIRED', async () => {
      const res = await registrar({
        token: google('uid-ana', { nombre: undefined }),
      });
      expect(res.status).toBe(400);
      expect(cuerpo(res)).toMatchObject({
        code: 'FULL_NAME_REQUIRED',
        message: 'Indicá tu nombre completo',
      });
      expect(filas).toHaveLength(0);
    });

    it.each([
      [
        'sin consentimiento',
        { phone_number: CUERPO.phone_number },
        'TERMS_NOT_ACCEPTED',
      ],
      [
        'términos en false',
        { ...CUERPO, acceptedTerms: false },
        'TERMS_NOT_ACCEPTED',
      ],
      [
        'privacidad sin aceptar',
        { ...CUERPO, acceptedPrivacy: undefined },
        'PRIVACY_NOT_ACCEPTED',
      ],
    ])('%s: %s', async (_caso, body, code) => {
      const res = await registrar({ token: google('uid-ana'), body });
      expect(res.status).toBe(400);
      expect(cuerpo(res).code).toBe(code);
      expect(filas).toHaveLength(0);
    });
  });

  describe('401', () => {
    it('sin X-Client-Source: MISSING_CLIENT_SOURCE', async () => {
      const res = await registrar({ token: google('uid-ana'), origen: null });
      expect(res.status).toBe(401);
      expect(cuerpo(res).code).toBe('MISSING_CLIENT_SOURCE');
    });

    it('sin token: MISSING_TOKEN', async () => {
      const res = await registrar({});
      expect(res.status).toBe(401);
      expect(cuerpo(res).code).toBe('MISSING_TOKEN');
    });

    it('token vencido: el code de Firebase y authCode TOKEN_EXPIRED', async () => {
      const res = await registrar({ token: 'vencido' });
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({
        code: 'auth/id-token-expired',
        authCode: 'TOKEN_EXPIRED',
      });
    });

    it('token inválido: authCode TOKEN_INVALID', async () => {
      const res = await registrar({ token: 'basura' });
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({ authCode: 'TOKEN_INVALID' });
    });

    it.each(['panel-app', 'driver-app'])(
      'desde %s (no es la app de clientes): INVALID_CLIENT_SOURCE_ROLE, sin crear nada',
      async (origen) => {
        const res = await registrar({ token: google('uid-ana'), origen });
        expect(res.status).toBe(401);
        expect(cuerpo(res).code).toBe('INVALID_CLIENT_SOURCE_ROLE');
        expect(filas).toHaveLength(0);
      },
    );

    it('la cuenta del token es de un admin: INVALID_CLIENT_SOURCE_ROLE', async () => {
      const token = google('uid-admin');
      existente({
        firebaseUid: 'uid-admin',
        email: 'uid-admin@gmail.com',
        role: { roleId: 'rol-admin', type: RoleType.ADMIN },
      });
      const res = await registrar({ token });
      expect(res.status).toBe(401);
      expect(cuerpo(res).code).toBe('INVALID_CLIENT_SOURCE_ROLE');
    });

    it('la cuenta del token está bloqueada: ACCOUNT_BLOCKED', async () => {
      const token = google('uid-ana');
      existente({
        firebaseUid: 'uid-ana',
        email: 'uid-ana@gmail.com',
        blocked: true,
      });
      const res = await registrar({ token });
      expect(res.status).toBe(401);
      expect(cuerpo(res).code).toBe('ACCOUNT_BLOCKED');
    });
  });

  describe('403', () => {
    it('el token no es de Google (correo y clave): GOOGLE_PROVIDER_REQUIRED, sin crear nada', async () => {
      const res = await registrar({ token: conClave('uid-clave') });
      expect(res.status).toBe(403);
      expect(cuerpo(res)).toMatchObject({
        code: 'GOOGLE_PROVIDER_REQUIRED',
        message: 'Este registro es sólo para cuentas de Google',
      });
      expect(filas).toHaveLength(0);
    });
  });

  describe('409', () => {
    it('el uid ya tiene cuenta: ALREADY_REGISTERED', async () => {
      const token = google('uid-ana');
      await registrar({ token }).expect(201);
      const res = await registrar({
        token,
        body: { ...CUERPO, phone_number: '+5493764000222' },
      });
      expect(res.status).toBe(409);
      expect(cuerpo(res).code).toBe('ALREADY_REGISTERED');
      expect(filas).toHaveLength(1);
    });

    it.each([
      ['con clave', {}],
      ['dado de baja', { deleted: true }],
    ])(
      'el correo del token ya está en la base (%s): EMAIL_ALREADY_REGISTERED, sin vincular el uid',
      async (_caso, extra) => {
        const token = google('uid-ana', { email: 'Ana@Gmail.com' });
        existente({
          email: 'ana@gmail.com',
          firebaseUid: 'uid-de-la-clave',
          ...extra,
        });
        const res = await registrar({ token });
        expect(res.status).toBe(409);
        expect(cuerpo(res)).toMatchObject({
          code: 'EMAIL_ALREADY_REGISTERED',
          message:
            'Ese correo ya tiene una cuenta con contraseña: ingresá con tu correo y tu contraseña',
        });
        expect(filas).toHaveLength(1);
        expect(filas[0].firebaseUid).toBe('uid-de-la-clave');
        expect(perfiles).toEqual([]);
        expect(consentimientosGuardados).toEqual([]);
      },
    );

    it('el teléfono ya está en uso: 409 como /v3/auth/registro', async () => {
      existente({ phoneNumber: CUERPO.phone_number });
      const res = await registrar({ token: google('uid-ana') });
      expect(res.status).toBe(409);
      expect(cuerpo(res).message).toBe('Email o teléfono ya en uso');
      expect(filas).toHaveLength(1);
    });

    it.each([
      ['términos', { termsVersion: '2020-01-01' }, 'TERMS_VERSION_OUTDATED'],
      [
        'privacidad',
        { privacyVersion: '2020-01-01' },
        'PRIVACY_VERSION_OUTDATED',
      ],
    ])(
      'versión vencida de %s: %s, con la vigente',
      async (_doc, cambio, code) => {
        const res = await registrar({
          token: google('uid-ana'),
          body: { ...CUERPO, ...cambio },
        });
        expect(res.status).toBe(409);
        expect(cuerpo(res).code).toBe(code);
        expect(cuerpo(res).currentVersion).toBe('2026-11-17');
        expect(filas).toHaveLength(0);
      },
    );
  });

  describe('atomicidad y carrera', () => {
    it('si el consentimiento falla, no queda usuario ni perfil (rollback) y es un 500', async () => {
      fallarElConsentimiento = true;
      const res = await registrar({ token: google('uid-ana') });
      expect(res.status).toBe(500);
      expect(filas).toHaveLength(0);
      expect(perfiles).toEqual([]);
    });

    it('dos altas a la vez con el mismo uid: una 201 y la otra 409 ALREADY_REGISTERED, nunca dos usuarios', async () => {
      const token = google('uid-ana');
      const respuestas = await Promise.all(
        Array.from({ length: 5 }, () => registrar({ token })),
      );
      const estados = respuestas.map((r) => r.status).sort();
      expect(estados).toEqual([201, 409, 409, 409, 409]);
      for (const r of respuestas.filter((x) => x.status === 409)) {
        expect(cuerpo(r).code).toBe('ALREADY_REGISTERED');
      }
      expect(filas.filter((f) => f.firebaseUid === 'uid-ana')).toHaveLength(1);
      expect(perfiles).toHaveLength(1);
      expect(consentimientosGuardados).toHaveLength(1);
    });

    it('dos altas a la vez con el mismo correo y distinto uid: sólo una entra', async () => {
      const a = google('uid-a', { email: 'igual@gmail.com' });
      const b = google('uid-b', { email: 'igual@gmail.com' });
      const [ra, rb] = await Promise.all([
        registrar({ token: a }),
        registrar({
          token: b,
          body: { ...CUERPO, phone_number: '+5493764000222' },
        }),
      ]);
      expect([ra.status, rb.status].sort()).toEqual([201, 409]);
      const perdedora = ra.status === 409 ? ra : rb;
      expect(cuerpo(perdedora).code).toBe('EMAIL_ALREADY_REGISTERED');
      // El lock por correo la frena en el chequeo: ni siquiera llega al insert.
      expect(usuarios.crearEnTransaccion).toHaveBeenCalledTimes(1);
      expect(filas).toHaveLength(1);
      expect(perfiles).toHaveLength(1);
    });

    it('dos altas a la vez con los mismos uid y correo no se traban entre sí (locks en orden estable)', async () => {
      const a = google('uid-a', { email: 'igual@gmail.com' });
      const respuestas = await Promise.all([
        registrar({ token: a }),
        registrar({ token: a }),
        registrar({ token: a }),
      ]);
      expect(respuestas.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    });

    it('respaldo: si la restricción única del correo se adelanta a los chequeos, sale EMAIL_ALREADY_REGISTERED', async () => {
      existente({ email: 'ana@gmail.com', firebaseUid: 'uid-de-la-clave' });
      chequeosCiegos = true;
      const res = await registrar({
        token: google('uid-ana', { email: 'ana@gmail.com' }),
      });
      expect(res.status).toBe(409);
      expect(cuerpo(res).code).toBe('EMAIL_ALREADY_REGISTERED');
    });

    it('respaldo: si la restricción única del uid se adelanta a los chequeos, sale ALREADY_REGISTERED', async () => {
      const token = google('uid-ana');
      existente({
        email: 'otro@x.com',
        phoneNumber: '+5493764777777',
        firebaseUid: 'uid-ana',
      });
      chequeosCiegos = true;
      // El guard ve la cuenta (la identidad la resuelve por `findParaSesion`), así
      // que se simula la carrera con un token sin cuenta visible para el guard.
      usuarios.findParaSesion.mockResolvedValueOnce(null);
      const res = await registrar({ token });
      expect(res.status).toBe(409);
      expect(cuerpo(res).code).toBe('ALREADY_REGISTERED');
    });
  });

  describe('429', () => {
    it('por IP: 11 pedidos desde la misma IP con tokens distintos, el 11.º da 429', async () => {
      const estados: number[] = [];
      for (let i = 0; i < 11; i++) {
        const res = await registrar({ token: conClave(`uid-clave-${i}`) });
        estados.push(res.status);
      }
      expect(estados.slice(0, 10)).toEqual(Array(10).fill(403));
      expect(estados[10]).toBe(429);
    });

    it('pasado el cupo de 10 por minuto', async () => {
      const token = conClave('uid-clave');
      for (let i = 0; i < 10; i++) {
        await registrar({ token }).expect(403);
      }
      const res = await registrar({ token });
      expect(res.status).toBe(429);
    });
  });
});
