import {
  BadRequestException,
  ConflictException,
  HttpException,
} from '@nestjs/common';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  getMetadataArgsStorage,
  type DataSource,
  type EntityManager,
  type QueryRunner,
} from 'typeorm';
import { hashDeBody } from '../../common/interceptors/idempotency.interceptor';
import { Distributor } from '../../distributor/entities/distributor.entity';
import {
  DistribuidoraCreadaEvent,
  EVENTO_DISTRIBUIDORA_CREADA,
} from '../../distributor/events/distribuidora-creada.event';
import { AltaGuiadaYPlantillas1795000000420 } from '../../migrations/1795000000420-AltaGuiadaYPlantillas';
import { AltaGuiadaIntentoPendienteYAdmin1795000000451 } from '../../migrations/1795000000451-AltaGuiadaIntentoPendienteYAdmin';
import { User } from '../../users/entities/user.entity';
import {
  PlatformTemplate,
  PlatformTemplateKind,
} from '../templates/entities/platform-template.entity';
import {
  CreateOnboardingDto,
  OnboardingHistoryQueryDto,
  ValidateOnboardingDto,
} from './dto/onboarding.dto';
import { OnboardingRun } from './entities/onboarding-run.entity';
import { OnboardingCleanupService } from './onboarding-cleanup.service';
import { asegurarUidVinculable } from '../../firebase/vinculo-de-uid';
import { OnboardingController } from './onboarding.controller';
import {
  MOTIVO_DE_MODULO_DEL_ALTA,
  OnboardingService,
} from './onboarding.service';

const CLAVE = '3f2b8c1e-7a4d-4e5f-9b6a-1c2d3e4f5a6b';
/** Lo que identifica cada escritura del registro del alta. */
const INTENTO = `VALUES ($1, $2, 'pending', $3::jsonb, $4)`;
const ANOTA_UID = `SET "orphan_firebase_uid" = $2`;
const CIERRE_FALLIDO = `SET "status" = 'failed', "error" = $2, "orphan_firebase_uid" = $3`;
const CUADRADO = [
  [-55.9, -27.36],
  [-55.88, -27.36],
  [-55.88, -27.38],
  [-55.9, -27.38],
];

function pedido(
  parcial: Partial<CreateOnboardingDto> = {},
): CreateOnboardingDto {
  return {
    company: { name: 'Gas del Sur', slug: 'gas-del-sur' },
    firstAdmin: { fullName: 'Ana Pérez', email: 'ana@gasdelsur.com' },
    plan: { code: 'trial' },
    ...parcial,
  };
}

function plantilla(
  kind: PlatformTemplateKind,
  payload: Record<string, unknown>,
  parcial: Partial<PlatformTemplate> = {},
): PlatformTemplate {
  return Object.assign(new PlatformTemplate(), {
    templateId: `p-${kind}`,
    kind,
    name: `Plantilla ${kind}`,
    version: 2,
    payload,
    isActive: true,
    ...parcial,
  });
}

const CATALOGO = plantilla(PlatformTemplateKind.CATALOG, {
  items: [
    { type: 'Garrafa 10 kg', weight: 10, price: 15000 },
    { type: 'Garrafa 15 kg', weight: 15, price: 21500.5 },
  ],
});
const ZONAS = plantilla(PlatformTemplateKind.COVERAGE_ZONES, {
  zones: [{ name: 'Centro', polygon: CUADRADO }],
});
const PROCESOS = plantilla(PlatformTemplateKind.PROCESS_PARAMS, {
  processes: { fleet_planner: { cronHour: 4 } },
});

async function respuestaDe(promesa: Promise<unknown>): Promise<{
  status: number;
  cuerpo: Record<string, unknown>;
}> {
  try {
    await promesa;
  } catch (error) {
    if (!(error instanceof HttpException)) throw error;
    return {
      status: error.getStatus(),
      cuerpo: error.getResponse() as Record<string, unknown>,
    };
  }
  throw new Error('no falló');
}

describe('OnboardingService', () => {
  /** Lo que devuelve cada consulta suelta, por un texto que la identifica. */
  let filas: Record<string, unknown[]>;
  const consultas: Array<[string, unknown[] | undefined]> = [];
  const enTransaccion: Array<[string, unknown[] | undefined]> = [];
  let registroDelAlta: unknown[];
  let fallaDelRegistro: Error | null;

  const empresas = {
    create: jest.fn((d: object) => d),
    save: jest.fn((d: object) =>
      Promise.resolve({ ...d, distributorId: 'emp-1' }),
    ),
  };
  const manager = {
    getRepository: jest.fn(() => empresas),
    query: jest.fn((sql: string, p?: unknown[]) => {
      enTransaccion.push([sql, p]);
      if (sql.includes('"plan_snapshot" ->')) {
        return Promise.resolve([{ modules: ['chat', 'express'] }]);
      }
      if (sql.includes(`"status" = 'completed'`)) {
        return Promise.resolve([registroDelAlta, registroDelAlta.length]);
      }
      return Promise.resolve([]);
    }),
  };
  const dataSource = {
    query: jest.fn((sql: string, p?: unknown[]) => {
      consultas.push([sql, p]);
      if (sql.includes(CIERRE_FALLIDO) && fallaDelRegistro) {
        return Promise.reject(fallaDelRegistro);
      }
      const clave = Object.keys(filas).find((k) => sql.includes(k));
      return Promise.resolve(clave ? filas[clave] : []);
    }),
    transaction: jest.fn((cb: (m: typeof manager) => Promise<unknown>) =>
      cb(manager),
    ),
  };
  const redis = {
    withLock: jest.fn(
      async (_clave: string, _ms: number, fn: () => Promise<unknown>) => ({
        obtenido: true,
        valor: await fn(),
      }),
    ),
  };
  const firebase = {
    createUser: jest.fn(),
    deleteUser: jest.fn(),
    getUserByEmail: jest.fn(),
  };
  const plantillas = { paraElAlta: jest.fn() };
  const roles = { findByType: jest.fn() };
  const users = { checkUserExists: jest.fn(), crearEnTransaccion: jest.fn() };
  const admins = { crearPerfil: jest.fn() };
  const employees = { crearParaUsuario: jest.fn() };
  const garrafas = { crearEn: jest.fn() };
  const zonas = { crearEn: jest.fn() };
  const procesos = { sembrar: jest.fn() };
  const modulos = { guardarExcepcionEn: jest.fn() };
  const correos = { encolarAltaDeEmpresa: jest.fn() };
  const siembra = () => ({ sembrar: jest.fn() });
  const cajas = siembra();
  const depositos = siembra();
  const puestos = siembra();
  const planesDeFlota = siembra();
  const eventos = { emit: jest.fn() };
  const limpieza = { limpiar: jest.fn() };
  const leads = {
    validarConvertible: jest.fn(),
    convertirDesdeAlta: jest.fn(),
  };

  const servicio = new OnboardingService(
    dataSource as unknown as DataSource,
    redis as never,
    firebase as never,
    plantillas as never,
    roles as never,
    users as never,
    admins as never,
    employees as never,
    garrafas as never,
    zonas as never,
    procesos as never,
    modulos as never,
    correos as never,
    cajas as never,
    depositos as never,
    puestos as never,
    planesDeFlota as never,
    eventos as unknown as EventEmitter2,
    limpieza as never,
    leads as never,
  );

  const sqlDe = (
    lista: Array<[string, unknown[] | undefined]>,
    texto: string,
  ) => lista.find(([sql]) => sql.includes(texto));

  beforeEach(() => {
    jest.clearAllMocks();
    consultas.length = 0;
    enTransaccion.length = 0;
    registroDelAlta = [{ onboarding_id: 'alta-1' }];
    fallaDelRegistro = null;
    filas = {
      '"platform_plan"': [{ plan_code: 'trial', trial_days: 30 }],
      [INTENTO]: [{ onboarding_id: 'alta-1' }],
    };
    plantillas.paraElAlta.mockResolvedValue({
      plantillas: [],
      noAplicables: [],
    });
    roles.findByType.mockResolvedValue({ roleId: 'rol-admin' });
    users.checkUserExists.mockResolvedValue({ email: false });
    users.crearEnTransaccion.mockResolvedValue({ userId: 'usr-1' });
    firebase.createUser.mockResolvedValue({ uid: 'fb-1' });
    firebase.deleteUser.mockResolvedValue(undefined);
    limpieza.limpiar.mockResolvedValue('deleted');
    leads.validarConvertible.mockResolvedValue(undefined);
    leads.convertirDesdeAlta.mockResolvedValue(undefined);
    firebase.getUserByEmail.mockRejectedValue({ code: 'auth/user-not-found' });
  });

  describe('validar', () => {
    it('sin nada cargado no hay conflictos ni consultas de más', async () => {
      expect(await servicio.validar({})).toEqual({
        valid: true,
        conflicts: [],
      });
      expect(dataSource.query).not.toHaveBeenCalled();
      expect(plantillas.paraElAlta).toHaveBeenCalledWith({});
    });

    it('un pedido libre es válido y pregunta el correo también a Firebase', async () => {
      expect(await servicio.validar(pedido())).toEqual({
        valid: true,
        conflicts: [],
      });
      expect(firebase.getUserByEmail).toHaveBeenCalledWith('ana@gasdelsur.com');
      expect(firebase.createUser).not.toHaveBeenCalled();
    });

    it('con leadId valida que el lead sea convertible sin escribir nada', async () => {
      await servicio.validar({
        leadId: '70822358-a68b-44a9-90c6-049d0f0b3318',
      });
      expect(leads.validarConvertible).toHaveBeenCalledWith(
        '70822358-a68b-44a9-90c6-049d0f0b3318',
      );
      expect(leads.convertirDesdeAlta).not.toHaveBeenCalled();
    });

    it('junta todos los conflictos, cada uno con su campo y su código', async () => {
      filas['"distributor"'] = [{}];
      filas['"platform_plan"'] = [{ plan_code: 'basic', trial_days: null }];
      users.checkUserExists.mockResolvedValue({ email: true });
      plantillas.paraElAlta.mockResolvedValue({
        plantillas: [],
        noAplicables: [
          {
            field: 'templates.catalog',
            message: 'La plantilla es de otro tipo',
          },
        ],
      });
      const r = await servicio.validar(
        pedido({
          plan: { code: 'basic', trialDays: 3 },
          modules: {
            nada: true,
            chat: 'si' as unknown as boolean,
            express: true,
          },
          theme: { primaryColor: '#FFFF00' },
        }),
      );
      expect(r.valid).toBe(false);
      expect(r.conflicts.map((c) => [c.field, c.code])).toEqual([
        ['company.slug', 'DISTRIBUTOR_SLUG_TAKEN'],
        ['firstAdmin.email', 'EMAIL_ALREADY_REGISTERED'],
        ['plan.trialDays', 'TRIAL_DAYS_NOT_ALLOWED'],
        ['templates.catalog', 'TEMPLATE_INVALID'],
        ['modules.nada', 'MODULE_UNKNOWN'],
        ['modules.chat', 'MODULE_UNKNOWN'],
        ['theme.primaryColor', 'THEME_CONTRAST_INSUFFICIENT'],
      ]);
      expect(r.conflicts[0]).toEqual({
        field: 'company.slug',
        code: 'DISTRIBUTOR_SLUG_TAKEN',
        message: 'Ya hay una empresa con ese identificador (slug)',
      });
      expect(r.conflicts[5].message).toBe(
        'El valor del módulo tiene que ser true o false',
      );
      expect(firebase.getUserByEmail).not.toHaveBeenCalled();
    });

    it('plan inexistente; tema con acento que contrasta', async () => {
      filas['"platform_plan"'] = [];
      const r = await servicio.validar({
        plan: { code: 'nada' },
        theme: { primaryColor: '#1D4ED8', accentColor: '#0F766E' },
      });
      expect(r.conflicts).toEqual([
        {
          field: 'plan.code',
          code: 'PLAN_NOT_FOUND',
          message: 'El plan no existe o está dado de baja',
        },
      ]);
    });

    it('el correo con cuenta en Firebase aunque no esté en la base está tomado', async () => {
      firebase.getUserByEmail.mockResolvedValue({ uid: 'otra' });
      const r = await servicio.validar({ firstAdmin: pedido().firstAdmin });
      expect(r.conflicts.map((c) => c.code)).toEqual([
        'EMAIL_ALREADY_REGISTERED',
      ]);
    });

    it('si Firebase no contesta, validate no da el correo por tomado', async () => {
      firebase.getUserByEmail.mockRejectedValue(new Error('timeout'));
      expect(
        (await servicio.validar({ firstAdmin: pedido().firstAdmin })).valid,
      ).toBe(true);
    });
  });

  describe('crear: la clave de idempotencia', () => {
    it('sin clave o con una que no es UUID v4: 400 y no consulta nada', async () => {
      expect(
        await respuestaDe(servicio.crear(pedido(), undefined, 'super-1')),
      ).toMatchObject({
        status: 400,
        cuerpo: { code: 'IDEMPOTENCY_KEY_REQUIRED' },
      });
      expect(
        await respuestaDe(servicio.crear(pedido(), 'abc', 'super-1')),
      ).toMatchObject({
        status: 400,
        cuerpo: { code: 'IDEMPOTENCY_KEY_INVALID' },
      });
      expect(dataSource.query).not.toHaveBeenCalled();
    });

    it('la misma clave con el mismo cuerpo devuelve el alta hecha sin crear nada', async () => {
      const cuerpo = pedido();
      filas['"idempotency_key" = $1'] = [
        {
          onboarding_id: 'alta-0',
          distributor_id: 'emp-0',
          status: 'completed',
          request_hash: hashDeBody(cuerpo),
          request: cuerpo,
          templates_applied: [],
          admin_user_id: 'usr-0',
        },
      ];
      expect(
        await servicio.crear(cuerpo, CLAVE.toUpperCase(), 'super-1'),
      ).toEqual({
        onboardingId: 'alta-0',
        distributorId: 'emp-0',
        slug: 'gas-del-sur',
        adminUserId: 'usr-0',
        applied: [],
      });
      expect(consultas[0][1]).toEqual([CLAVE]);
      expect(redis.withLock).not.toHaveBeenCalled();
      expect(firebase.createUser).not.toHaveBeenCalled();
    });

    it('la misma clave con otro cuerpo: 409 IDEMPOTENCY_KEY_REUSED', async () => {
      filas['"idempotency_key" = $1'] = [
        {
          status: 'completed',
          request_hash: 'f'.repeat(64),
          request: pedido(),
        },
      ];
      expect(
        await respuestaDe(servicio.crear(pedido(), CLAVE, 'super-1')),
      ).toMatchObject({
        status: 409,
        cuerpo: { code: 'IDEMPOTENCY_KEY_REUSED' },
      });
    });

    it('leadId forma parte de la huella de idempotencia', async () => {
      const sinLead = pedido();
      filas['"idempotency_key" = $1'] = [
        {
          status: 'completed',
          request_hash: hashDeBody(sinLead),
          request: sinLead,
        },
      ];
      expect(
        await respuestaDe(
          servicio.crear(
            pedido({ leadId: '70822358-a68b-44a9-90c6-049d0f0b3318' }),
            CLAVE,
            'super-1',
          ),
        ),
      ).toMatchObject({
        status: 409,
        cuerpo: { code: 'IDEMPOTENCY_KEY_REUSED' },
      });
    });

    it('otra request con la misma clave en curso: 409 IDEMPOTENCY_IN_PROGRESS', async () => {
      redis.withLock.mockResolvedValueOnce({ obtenido: false } as never);
      expect(
        await respuestaDe(servicio.crear(pedido(), CLAVE, 'super-1')),
      ).toMatchObject({
        status: 409,
        cuerpo: { code: 'IDEMPOTENCY_IN_PROGRESS' },
      });
      expect(redis.withLock).toHaveBeenCalledWith(
        `onboarding:${CLAVE}`,
        30_000,
        expect.any(Function),
      );
    });

    it('si el alta terminó mientras se esperaba el cerrojo, devuelve esa', async () => {
      const cuerpo = pedido();
      const hecha = {
        onboarding_id: 'alta-0',
        distributor_id: 'emp-0',
        status: 'completed',
        request_hash: `${hashDeBody(cuerpo)} `,
        request: cuerpo,
        templates_applied: [],
        admin_user_id: 'usr-0',
      };
      let lecturas = 0;
      dataSource.query.mockImplementation(() =>
        Promise.resolve(++lecturas === 1 ? [] : [hecha]),
      );
      const r = await servicio.crear(cuerpo, CLAVE, 'super-1');
      expect(r.onboardingId).toBe('alta-0');
      expect(firebase.createUser).not.toHaveBeenCalled();
      dataSource.query.mockImplementation((sql: string, p?: unknown[]) => {
        consultas.push([sql, p]);
        if (sql.includes(CIERRE_FALLIDO) && fallaDelRegistro) {
          return Promise.reject(fallaDelRegistro);
        }
        const clave = Object.keys(filas).find((k) => sql.includes(k));
        return Promise.resolve(clave ? filas[clave] : []);
      });
    });
  });

  describe('crear: el alta', () => {
    it('crea todo en una transacción, con la cuenta de Firebase antes', async () => {
      plantillas.paraElAlta.mockResolvedValue({
        plantillas: [CATALOGO, ZONAS, PROCESOS],
        noAplicables: [],
      });
      const cuerpo = pedido({
        company: {
          name: 'Gas del Sur',
          slug: 'gas-del-sur',
          legalName: 'Gas del Sur SRL',
          taxId: '30712345678',
          email: 'contacto@gasdelsur.com',
          phone: '+5493764000000',
        },
        plan: { code: 'trial', trialDays: 15 },
        templates: { catalog: 'p-catalog' },
        modules: {
          chat: true,
          express: false,
          assistant: true,
          whatsapp: false,
        },
        theme: {
          primaryColor: '#1D4ED8',
          accentColor: '#0F766E',
          displayName: 'Gas',
        },
      });

      const r = await servicio.crear(cuerpo, CLAVE, 'super-1');

      const aplicadas = [
        {
          kind: 'catalog',
          templateId: 'p-catalog',
          name: 'Plantilla catalog',
          version: 2,
          created: 2,
        },
        {
          kind: 'coverage_zones',
          templateId: 'p-coverage_zones',
          name: 'Plantilla coverage_zones',
          version: 2,
          created: 1,
        },
        {
          kind: 'process_params',
          templateId: 'p-process_params',
          name: 'Plantilla process_params',
          version: 2,
          created: 1,
        },
      ];
      expect(r).toEqual({
        onboardingId: 'alta-1',
        distributorId: 'emp-1',
        slug: 'gas-del-sur',
        adminUserId: 'usr-1',
        applied: aplicadas,
      });

      expect(firebase.createUser).toHaveBeenCalledWith({
        email: 'ana@gasdelsur.com',
        displayName: 'Ana Pérez',
      });
      expect(firebase.getUserByEmail).not.toHaveBeenCalled();
      expect(firebase.createUser.mock.invocationCallOrder[0]).toBeLessThan(
        dataSource.transaction.mock.invocationCallOrder[0],
      );
      expect(manager.getRepository).toHaveBeenCalledWith(Distributor);
      expect(empresas.create).toHaveBeenCalledWith({
        name: 'Gas del Sur',
        slug: 'gas-del-sur',
        legalName: 'Gas del Sur SRL',
        taxId: '30712345678',
        email: 'contacto@gasdelsur.com',
        phone: '+5493764000000',
        plan: 'trial',
      });
      expect(
        sqlDe(enTransaccion, 'UPDATE "distributor_subscription"')?.[1],
      ).toEqual(['emp-1', 'trial', 'trial', 15]);
      for (const s of [cajas, depositos, puestos, planesDeFlota]) {
        expect(s.sembrar).toHaveBeenCalledWith(manager, 'emp-1');
      }
      expect(users.crearEnTransaccion).toHaveBeenCalledWith(manager, {
        email: 'ana@gasdelsur.com',
        fullName: 'Ana Pérez',
        firebaseUid: 'fb-1',
        roleId: 'rol-admin',
      });
      expect(admins.crearPerfil).toHaveBeenCalledWith(
        manager,
        'usr-1',
        'emp-1',
      );
      expect(employees.crearParaUsuario).toHaveBeenCalledWith(manager, {
        rol: 'admin',
        distributorId: 'emp-1',
        userId: 'usr-1',
        fullName: 'Ana Pérez',
      });
      expect(garrafas.crearEn).toHaveBeenCalledTimes(2);
      expect(garrafas.crearEn).toHaveBeenCalledWith(
        manager,
        { type: 'Garrafa 10 kg', weight: 10, price: 15000, stock: 0 },
        'emp-1',
      );
      expect(zonas.crearEn).toHaveBeenCalledWith(
        manager,
        { name: 'Centro', polygon: CUADRADO },
        'emp-1',
      );
      expect(procesos.sembrar).toHaveBeenCalledWith(
        manager,
        'emp-1',
        'fleet_planner',
        { cronHour: 4 },
        'super-1',
      );
      // El plan trae chat y express: sólo lo que se aparta deja excepción.
      expect(
        (modulos.guardarExcepcionEn.mock.calls as unknown[][]).map((c) => c[1]),
      ).toEqual([
        {
          distributorId: 'emp-1',
          moduleKey: 'express',
          enabled: false,
          reason: MOTIVO_DE_MODULO_DEL_ALTA,
          expiresAt: null,
          actorUserId: 'super-1',
        },
        expect.objectContaining({ moduleKey: 'assistant', enabled: true }),
      ]);
      const tema = sqlDe(enTransaccion, 'INSERT INTO "distributor_theme"')?.[1];
      expect(tema?.slice(0, 4)).toEqual(['emp-1', '#1D4ED8', '#0F766E', 'Gas']);
      expect(tema?.[6]).toBe('super-1');
      expect(correos.encolarAltaDeEmpresa).toHaveBeenCalledWith(manager, {
        to: 'ana@gasdelsur.com',
        displayName: 'Ana Pérez',
        companyName: 'Gas del Sur',
        slug: 'gas-del-sur',
        distributorId: 'emp-1',
        recipientUserId: 'usr-1',
      });
      // El intento se registra antes de la cuenta y el uid se anota apenas
      // Firebase lo devuelve, antes de la transacción.
      const intento = consultas.findIndex(([sql]) => sql.includes(INTENTO));
      expect(consultas[intento][1]).toEqual([
        CLAVE,
        hashDeBody(cuerpo),
        JSON.stringify(cuerpo),
        'super-1',
      ]);
      expect(consultas[intento][0]).toContain(
        `AND "onboarding_run"."request_hash" = EXCLUDED."request_hash"`,
      );
      // El reintento de una fallida toma su propia fecha: la limpieza sólo adopta
      // por correo cuentas creadas desde el reintento, no desde el primer intento.
      expect(consultas[intento][0]).toMatch(/"created_at" = now\(\)/);
      expect(dataSource.query.mock.invocationCallOrder[intento]).toBeLessThan(
        firebase.createUser.mock.invocationCallOrder[0],
      );
      const anota = consultas.findIndex(([sql]) => sql.includes(ANOTA_UID));
      expect(consultas[anota][1]).toEqual(['alta-1', 'fb-1']);
      expect(firebase.createUser.mock.invocationCallOrder[0]).toBeLessThan(
        dataSource.query.mock.invocationCallOrder[anota],
      );
      expect(dataSource.query.mock.invocationCallOrder[anota]).toBeLessThan(
        dataSource.transaction.mock.invocationCallOrder[0],
      );
      const registro = sqlDe(enTransaccion, `"status" = 'completed'`);
      expect(registro?.[0]).toContain(
        `WHERE "onboarding_id" = $1 AND "status" = 'pending' AND "orphan_firebase_uid" = $5`,
      );
      expect(registro?.[1]).toEqual([
        'alta-1',
        'emp-1',
        JSON.stringify(aplicadas),
        'usr-1',
        'fb-1',
      ]);
      expect(sqlDe(consultas, CIERRE_FALLIDO)).toBeUndefined();
      expect(eventos.emit).toHaveBeenCalledWith(
        EVENTO_DISTRIBUIDORA_CREADA,
        new DistribuidoraCreadaEvent('emp-1', true),
      );
      expect(firebase.deleteUser).not.toHaveBeenCalled();
    });

    it('con leadId convierte el lead dentro de la transacción del alta', async () => {
      const leadId = '70822358-a68b-44a9-90c6-049d0f0b3318';
      await servicio.crear(pedido({ leadId }), CLAVE, 'super-1');
      expect(leads.convertirDesdeAlta).toHaveBeenCalledWith(manager, {
        leadId,
        distributorId: 'emp-1',
        onboardingId: 'alta-1',
        actorUserId: 'super-1',
      });
      expect(leads.convertirDesdeAlta.mock.invocationCallOrder[0]).toBeLessThan(
        users.crearEnTransaccion.mock.invocationCallOrder[0],
      );
    });

    it('lo mínimo: sin plantillas, módulos ni tema; la prueba dura lo del plan', async () => {
      await servicio.crear(pedido(), CLAVE, 'super-1');
      expect(empresas.create).toHaveBeenCalledWith(
        expect.objectContaining({
          legalName: null,
          taxId: null,
          email: null,
          phone: null,
        }),
      );
      expect(
        sqlDe(enTransaccion, 'UPDATE "distributor_subscription"')?.[1],
      ).toEqual(['emp-1', 'trial', 'trial', 30]);
      expect(sqlDe(enTransaccion, '"distributor_theme"')).toBeUndefined();
      expect(sqlDe(enTransaccion, '"plan_snapshot" ->')).toBeUndefined();
      expect(modulos.guardarExcepcionEn).not.toHaveBeenCalled();
      expect(garrafas.crearEn).not.toHaveBeenCalled();
    });

    it('un plan sin prueba nace activo y sin vencimiento; tema sin acento ni nombre', async () => {
      filas['"platform_plan"'] = [{ plan_code: 'basic', trial_days: null }];
      await servicio.crear(
        pedido({ plan: { code: 'basic' }, theme: { primaryColor: '#1D4ED8' } }),
        CLAVE,
        'super-1',
      );
      expect(
        sqlDe(enTransaccion, 'UPDATE "distributor_subscription"')?.[1],
      ).toEqual(['emp-1', 'basic', 'active', null]);
      expect(
        sqlDe(enTransaccion, 'INSERT INTO "distributor_theme"')?.[1]?.slice(
          1,
          4,
        ),
      ).toEqual(['#1D4ED8', null, null]);
    });
  });

  describe('crear: lo que se rechaza antes de crear nada', () => {
    const rechazo = async (cuerpo: CreateOnboardingDto) => {
      const r = await respuestaDe(servicio.crear(cuerpo, CLAVE, 'super-1'));
      expect(firebase.createUser).not.toHaveBeenCalled();
      expect(dataSource.transaction).not.toHaveBeenCalled();
      expect(sqlDe(consultas, 'INSERT INTO "onboarding_run"')).toBeUndefined();
      return r;
    };

    it('slug tomado: 409', async () => {
      filas['"distributor"'] = [{}];
      expect(await rechazo(pedido())).toMatchObject({
        status: 409,
        cuerpo: { code: 'DISTRIBUTOR_SLUG_TAKEN' },
      });
    });

    it('correo con cuenta en la base: 409', async () => {
      users.checkUserExists.mockResolvedValue({ email: true });
      expect(await rechazo(pedido())).toMatchObject({
        status: 409,
        cuerpo: { code: 'EMAIL_ALREADY_REGISTERED' },
      });
    });

    it('plan inexistente y días de prueba en un plan sin prueba: 400', async () => {
      filas['"platform_plan"'] = [];
      expect(await rechazo(pedido())).toMatchObject({
        status: 400,
        cuerpo: { code: 'PLAN_NOT_FOUND' },
      });
      filas['"platform_plan"'] = [{ plan_code: 'basic', trial_days: null }];
      expect(
        await rechazo(pedido({ plan: { code: 'basic', trialDays: 5 } })),
      ).toMatchObject({
        status: 400,
        cuerpo: { code: 'TRIAL_DAYS_NOT_ALLOWED' },
      });
    });

    it('plantilla inválida: 400 TEMPLATE_INVALID con el campo', async () => {
      plantillas.paraElAlta.mockResolvedValue({
        plantillas: [],
        noAplicables: [
          {
            field: 'templates.catalog',
            message: 'La plantilla es de otro tipo',
          },
        ],
      });
      expect(await rechazo(pedido())).toMatchObject({
        status: 400,
        cuerpo: {
          code: 'TEMPLATE_INVALID',
          message: ['templates.catalog: La plantilla es de otro tipo'],
        },
      });
    });

    it('módulo desconocido y contraste insuficiente: 400 con su código', async () => {
      expect(await rechazo(pedido({ modules: { nada: true } }))).toMatchObject({
        status: 400,
        cuerpo: { code: 'MODULE_UNKNOWN' },
      });
      expect(
        await rechazo(pedido({ theme: { primaryColor: '#FFFF00' } })),
      ).toMatchObject({
        status: 400,
        cuerpo: {
          code: 'THEME_CONTRAST_INSUFFICIENT',
          field: 'primaryColor',
          suggestion: expect.any(String) as unknown as string,
        },
      });
    });

    it('sin el rol de administrador sembrado: 500 y nada creado', async () => {
      roles.findByType.mockResolvedValue(null);
      expect((await rechazo(pedido())).status).toBe(500);
    });

    it('lead descartado: 409 y no crea la empresa', async () => {
      leads.validarConvertible.mockRejectedValueOnce(
        new ConflictException({ code: 'LEAD_NOT_CONVERTIBLE' }),
      );
      expect(
        await respuestaDe(
          servicio.crear(
            pedido({ leadId: '70822358-a68b-44a9-90c6-049d0f0b3318' }),
            CLAVE,
            'super-1',
          ),
        ),
      ).toMatchObject({
        status: 409,
        cuerpo: { code: 'LEAD_NOT_CONVERTIBLE' },
      });
      expect(firebase.createUser).not.toHaveBeenCalled();
      expect(empresas.save).not.toHaveBeenCalled();
    });

    it('lead ya cliente: 409 y no crea la empresa', async () => {
      leads.validarConvertible.mockRejectedValueOnce(
        new ConflictException({ code: 'LEAD_CUSTOMER_IS_FINAL' }),
      );
      expect(
        await respuestaDe(
          servicio.crear(
            pedido({ leadId: '70822358-a68b-44a9-90c6-049d0f0b3318' }),
            CLAVE,
            'super-1',
          ),
        ),
      ).toMatchObject({
        status: 409,
        cuerpo: { code: 'LEAD_CUSTOMER_IS_FINAL' },
      });
      expect(firebase.createUser).not.toHaveBeenCalled();
      expect(empresas.save).not.toHaveBeenCalled();
    });
  });

  describe('crear: la cuenta de Firebase', () => {
    const falla = () => sqlDe(consultas, CIERRE_FALLIDO)?.[1];

    it('el correo ya tiene cuenta en Firebase: 409, sin transacción y con el intento registrado', async () => {
      firebase.createUser.mockRejectedValue({
        code: 'auth/email-already-exists',
      });
      expect(
        await respuestaDe(servicio.crear(pedido(), CLAVE, 'super-1')),
      ).toMatchObject({
        status: 409,
        cuerpo: { code: 'EMAIL_ALREADY_REGISTERED' },
      });
      expect(dataSource.transaction).not.toHaveBeenCalled();
      expect(firebase.deleteUser).not.toHaveBeenCalled();
      expect(falla()).toEqual(['alta-1', 'EMAIL_ALREADY_REGISTERED', null]);
      expect(sqlDe(consultas, ANOTA_UID)).toBeUndefined();
    });

    it('correo que Firebase no acepta: 400', async () => {
      firebase.createUser.mockRejectedValue({ code: 'auth/invalid-email' });
      const r = await respuestaDe(servicio.crear(pedido(), CLAVE, 'super-1'));
      expect(r.status).toBe(400);
      expect(falla()?.[1]).toBe(
        'El correo del primer administrador no tiene un formato válido',
      );
    });

    it('Firebase no responde: 502 FIREBASE_UNAVAILABLE y nada creado', async () => {
      firebase.createUser.mockRejectedValue(new Error('ECONNRESET'));
      expect(
        await respuestaDe(servicio.crear(pedido(), CLAVE, 'super-1')),
      ).toMatchObject({
        status: 502,
        cuerpo: { code: 'FIREBASE_UNAVAILABLE' },
      });
      expect(dataSource.transaction).not.toHaveBeenCalled();
      expect(falla()?.[1]).toBe('FIREBASE_UNAVAILABLE');
    });

    it('si no se puede registrar la falla, igual sale el error del alta', async () => {
      firebase.createUser.mockRejectedValue(new Error('ECONNRESET'));
      fallaDelRegistro = new Error('sin base');
      expect(
        (await respuestaDe(servicio.crear(pedido(), CLAVE, 'super-1'))).status,
      ).toBe(502);
    });
  });

  describe('crear: la transacción falla y se compensa', () => {
    const falla = () => sqlDe(consultas, CIERRE_FALLIDO)?.[1];

    /** Lo que la compensación le pasa a la limpieza: la cuenta que creó esta llamada. */
    const cuentaDelIntento = {
      onboarding_id: 'alta-1',
      idempotency_key: CLAVE,
      status: 'failed',
      orphan_firebase_uid: 'fb-1',
      email: null,
      created_at: expect.any(Date) as unknown,
    };

    it('registra la falla con la cuenta anotada y delega el borrado en la limpieza; no avisa el alta', async () => {
      correos.encolarAltaDeEmpresa.mockRejectedValueOnce(
        new Error('x'.repeat(400)),
      );
      await expect(servicio.crear(pedido(), CLAVE, 'super-1')).rejects.toThrow(
        'xxx',
      );
      expect(falla()).toEqual(['alta-1', 'x'.repeat(300), 'fb-1']);
      expect(limpieza.limpiar).toHaveBeenCalledWith(cuentaDelIntento);
      // Primero queda anotada la falla, después se intenta borrar.
      const cierre = consultas.findIndex(([sql]) =>
        sql.includes(CIERRE_FALLIDO),
      );
      expect(dataSource.query.mock.invocationCallOrder[cierre]).toBeLessThan(
        limpieza.limpiar.mock.invocationCallOrder[0],
      );
      // Un solo camino borra cuentas: el protegido de la limpieza.
      expect(firebase.deleteUser).not.toHaveBeenCalled();
      expect(eventos.emit).not.toHaveBeenCalled();
    });

    it('otra alta ganó el slug en la carrera: 409 y la cuenta va a la limpieza', async () => {
      empresas.save.mockRejectedValueOnce({
        code: '23505',
        table: 'distributor',
      });
      expect(
        await respuestaDe(servicio.crear(pedido(), CLAVE, 'super-1')),
      ).toMatchObject({
        status: 409,
        cuerpo: { code: 'DISTRIBUTOR_SLUG_TAKEN' },
      });
      expect(limpieza.limpiar).toHaveBeenCalledWith(cuentaDelIntento);
      expect(falla()?.[1]).toBe('DISTRIBUTOR_SLUG_TAKEN');
    });

    it('otra alta ganó el correo: 409', async () => {
      users.crearEnTransaccion.mockRejectedValueOnce({
        code: '23505',
        table: 'user',
      });
      expect(
        await respuestaDe(servicio.crear(pedido(), CLAVE, 'super-1')),
      ).toMatchObject({
        status: 409,
        cuerpo: { code: 'EMAIL_ALREADY_REGISTERED' },
      });
    });

    it('un único de otra tabla, un error sin forma y una regla de un servicio suben como vinieron', async () => {
      const otroUnico = { code: '23505', table: 'gas_cylinder' };
      garrafas.crearEn.mockRejectedValueOnce(otroUnico);
      plantillas.paraElAlta.mockResolvedValue({
        plantillas: [CATALOGO],
        noAplicables: [],
      });
      await expect(servicio.crear(pedido(), CLAVE, 'super-1')).rejects.toBe(
        otroUnico,
      );
      cajas.sembrar.mockRejectedValueOnce('texto');
      await expect(servicio.crear(pedido(), CLAVE, 'super-1')).rejects.toBe(
        'texto',
      );
      const regla = new BadRequestException('Zona inválida');
      cajas.sembrar.mockRejectedValueOnce(regla);
      await expect(servicio.crear(pedido(), CLAVE, 'super-1')).rejects.toBe(
        regla,
      );
      expect(falla()?.[1]).toBeDefined();
      expect(limpieza.limpiar).toHaveBeenCalledTimes(3);
    });

    it('si la limpieza no la borra ahora (kept) o falla, la cuenta queda anotada y sale el error original', async () => {
      puestos.sembrar.mockRejectedValueOnce(new Error('falló la siembra'));
      limpieza.limpiar.mockResolvedValueOnce('kept');
      await expect(servicio.crear(pedido(), CLAVE, 'super-1')).rejects.toThrow(
        'falló la siembra',
      );
      expect(falla()).toEqual(['alta-1', 'falló la siembra', 'fb-1']);

      consultas.length = 0;
      puestos.sembrar.mockRejectedValueOnce(new Error('falló otra vez'));
      limpieza.limpiar.mockRejectedValueOnce(new Error('lock_timeout'));
      await expect(servicio.crear(pedido(), CLAVE, 'super-1')).rejects.toThrow(
        'falló otra vez',
      );
      expect(falla()).toEqual(['alta-1', 'falló otra vez', 'fb-1']);
    });

    it('la limpieza cerró el intento mientras tanto: 409, se deshace y la cuenta va a la limpieza', async () => {
      registroDelAlta = [];
      expect(
        await respuestaDe(servicio.crear(pedido(), CLAVE, 'super-1')),
      ).toMatchObject({
        status: 409,
        cuerpo: { code: 'IDEMPOTENCY_IN_PROGRESS' },
      });
      expect(limpieza.limpiar).toHaveBeenCalledWith(cuentaDelIntento);
    });

    it('un alta fallida con la misma clave y el mismo cuerpo se reintenta', async () => {
      filas['"idempotency_key" = $1'] = [
        {
          onboarding_id: 'alta-1',
          status: 'failed',
          request_hash: hashDeBody(pedido()),
          request: pedido(),
          orphan_firebase_uid: null,
        },
      ];
      expect(
        (await servicio.crear(pedido(), CLAVE, 'super-1')).onboardingId,
      ).toBe('alta-1');
      expect(limpieza.limpiar).not.toHaveBeenCalled();
    });

    it('un alta fallida con otro cuerpo: 409 IDEMPOTENCY_KEY_REUSED y nada creado', async () => {
      filas['"idempotency_key" = $1'] = [
        {
          onboarding_id: 'alta-0',
          status: 'failed',
          request_hash: 'f'.repeat(64),
          request: pedido(),
          orphan_firebase_uid: null,
        },
      ];
      expect(
        await respuestaDe(servicio.crear(pedido(), CLAVE, 'super-1')),
      ).toMatchObject({
        status: 409,
        cuerpo: { code: 'IDEMPOTENCY_KEY_REUSED' },
      });
      expect(redis.withLock).not.toHaveBeenCalled();
      expect(firebase.createUser).not.toHaveBeenCalled();
      expect(sqlDe(consultas, INTENTO)).toBeUndefined();
    });

    it('la fila cambió entre la lectura y el registro: con otro cuerpo 409 REUSED, con el mismo IN_PROGRESS', async () => {
      filas[INTENTO] = [];
      let lecturas = 0;
      const otraFila = () =>
        ++lecturas <= 2
          ? []
          : [{ status: 'failed', request_hash: 'f'.repeat(64) }];
      filas['"idempotency_key" = $1'] = [];
      dataSource.query.mockImplementation((sql: string, p?: unknown[]) => {
        consultas.push([sql, p]);
        if (sql.includes('"idempotency_key" = $1')) {
          return Promise.resolve(otraFila());
        }
        const clave = Object.keys(filas).find((k) => sql.includes(k));
        return Promise.resolve(clave ? filas[clave] : []);
      });
      expect(
        await respuestaDe(servicio.crear(pedido(), CLAVE, 'super-1')),
      ).toMatchObject({
        status: 409,
        cuerpo: { code: 'IDEMPOTENCY_KEY_REUSED' },
      });
      lecturas = -10;
      expect(
        await respuestaDe(servicio.crear(pedido(), CLAVE, 'super-1')),
      ).toMatchObject({
        status: 409,
        cuerpo: { code: 'IDEMPOTENCY_IN_PROGRESS' },
      });
      expect(firebase.createUser).not.toHaveBeenCalled();
      dataSource.query.mockImplementation((sql: string, p?: unknown[]) => {
        consultas.push([sql, p]);
        if (sql.includes(CIERRE_FALLIDO) && fallaDelRegistro) {
          return Promise.reject(fallaDelRegistro);
        }
        const clave = Object.keys(filas).find((k) => sql.includes(k));
        return Promise.resolve(clave ? filas[clave] : []);
      });
    });

    it('un intento pending con la misma clave: 409 IDEMPOTENCY_IN_PROGRESS sin crear cuenta', async () => {
      filas['"idempotency_key" = $1'] = [
        {
          onboarding_id: 'alta-0',
          status: 'pending',
          request_hash: hashDeBody(pedido()),
          request: pedido(),
          orphan_firebase_uid: 'fb-0',
        },
      ];
      expect(
        await respuestaDe(servicio.crear(pedido(), CLAVE, 'super-1')),
      ).toMatchObject({
        status: 409,
        cuerpo: { code: 'IDEMPOTENCY_IN_PROGRESS' },
      });
      expect(firebase.createUser).not.toHaveBeenCalled();
      expect(limpieza.limpiar).not.toHaveBeenCalled();
    });

    it('el reintento de una fallida con cuenta huérfana la borra primero; si no puede, 502 y no crea otra', async () => {
      const fallida = {
        onboarding_id: 'alta-1',
        idempotency_key: CLAVE,
        status: 'failed',
        request_hash: hashDeBody(pedido()),
        request: pedido(),
        orphan_firebase_uid: 'fb-0',
        created_at: '2026-12-05T10:00:00Z',
      };
      filas['"idempotency_key" = $1'] = [fallida];
      limpieza.limpiar.mockResolvedValueOnce('deleted');
      expect(
        (await servicio.crear(pedido(), CLAVE, 'super-1')).onboardingId,
      ).toBe('alta-1');
      expect(limpieza.limpiar).toHaveBeenCalledWith({
        ...fallida,
        email: 'ana@gasdelsur.com',
      });
      expect(limpieza.limpiar.mock.invocationCallOrder[0]).toBeLessThan(
        firebase.createUser.mock.invocationCallOrder[0],
      );

      jest.clearAllMocks();
      limpieza.limpiar.mockResolvedValueOnce('kept');
      expect(
        await respuestaDe(servicio.crear(pedido(), CLAVE, 'super-1')),
      ).toMatchObject({
        status: 502,
        cuerpo: { code: 'FIREBASE_UNAVAILABLE' },
      });
      expect(firebase.createUser).not.toHaveBeenCalled();
    });

    it('cae entre Firebase y la base: el intento queda pending con el uid anotado', async () => {
      // El proceso «muere» al empezar la transacción: ni compensación ni cierre.
      const caida = new Error('SIGKILL');
      dataSource.transaction.mockRejectedValueOnce(caida);
      limpieza.limpiar.mockRejectedValueOnce(new Error('sin red'));
      fallaDelRegistro = new Error('sin base');
      await expect(servicio.crear(pedido(), CLAVE, 'super-1')).rejects.toBe(
        caida,
      );
      // Lo que quedó escrito antes de la caída alcanza para que la limpieza
      // encuentre la cuenta: el intento pending y su uid.
      expect(sqlDe(consultas, INTENTO)).toBeDefined();
      expect(sqlDe(consultas, ANOTA_UID)?.[1]).toEqual(['alta-1', 'fb-1']);
    });
  });

  /**
   * La carrera que pidió la revisión: el alta falla después de crear la cuenta
   * y, mientras la compensación la borra, otra transacción intenta ligar ese
   * uid a un usuario. La compensación pasa por la limpieza de verdad, sobre una
   * base de mentira con el advisory lock por clave.
   */
  describe('falla de altaEn concurrente con un vínculo del mismo uid', () => {
    const vinculados = new Set<string>();
    const candados = new Map<string, Promise<void>>();
    const marcas = new Map<string, string>();
    const redisDeLaLimpieza = {
      get: (k: string) => Promise.resolve(marcas.get(k) ?? null),
      setex: (k: string, _s: number, v: string) => {
        marcas.set(k, v);
        return Promise.resolve();
      },
      del: (k: string) => {
        marcas.delete(k);
        return Promise.resolve();
      },
    };
    const tics = async (n = 10) => {
      for (let i = 0; i < n; i++) await new Promise(setImmediate);
    };
    let alPreguntarSiEstaLigada: (() => void) | null = null;
    const base = {
      query: () => Promise.resolve([]),
      transaction: async <T>(cb: (m: unknown) => Promise<T>): Promise<T> => {
        const sueltas: Array<() => void> = [];
        const tx = {
          query: async (sql: string, p: unknown[] = []) => {
            if (sql.includes('pg_advisory_xact_lock')) {
              const clave = String(p[0]);
              while (candados.has(clave)) await candados.get(clave);
              let soltar!: () => void;
              candados.set(
                clave,
                new Promise<void>((listo) => {
                  soltar = () => {
                    candados.delete(clave);
                    listo();
                  };
                }),
              );
              sueltas.push(soltar);
            } else if (sql.includes('FROM "user" WHERE "firebase_uid"')) {
              const ligada = vinculados.has(String(p[0]));
              const vinculo = alPreguntarSiEstaLigada;
              alPreguntarSiEstaLigada = null;
              vinculo?.();
              await tics();
              return ligada ? [{}] : [];
            }
            return [];
          },
        };
        try {
          return await cb(tx);
        } finally {
          sueltas.forEach((soltar) => soltar());
        }
      },
    };
    const limpiezaReal = new OnboardingCleanupService(
      base as unknown as DataSource,
      firebase as never,
      redisDeLaLimpieza as never,
    );
    limpiezaReal.esperaEntreIntentosMs = 0;
    const conLimpiezaReal = new OnboardingService(
      dataSource as unknown as DataSource,
      redis as never,
      firebase as never,
      plantillas as never,
      roles as never,
      users as never,
      admins as never,
      employees as never,
      garrafas as never,
      zonas as never,
      procesos as never,
      modulos as never,
      correos as never,
      cajas as never,
      depositos as never,
      puestos as never,
      planesDeFlota as never,
      eventos as unknown as EventEmitter2,
      limpiezaReal,
      leads as never,
    );
    /** Lo que hacen `crearEnTransaccion` y `vincularFirebaseUid` con el uid. */
    const vincular = (uid: string) =>
      base.transaction(async (tx) => {
        await asegurarUidVinculable(
          tx as EntityManager,
          redisDeLaLimpieza,
          uid,
        );
        vinculados.add(uid);
      });
    const slugTomadoEnLaCarrera = () =>
      empresas.save.mockRejectedValueOnce({
        code: '23505',
        table: 'distributor',
      });

    beforeEach(() => {
      vinculados.clear();
      candados.clear();
      marcas.clear();
      alPreguntarSiEstaLigada = null;
    });

    it('el vínculo que llega mientras se compensa espera el lock y falla limpio: la cuenta se borra y nadie queda ligado', async () => {
      slugTomadoEnLaCarrera();
      let vinculo: Promise<unknown> | undefined;
      alPreguntarSiEstaLigada = () => {
        vinculo = vincular('fb-1').then(
          () => 'vinculado',
          (error: unknown) => error,
        );
      };

      expect(
        await respuestaDe(conLimpiezaReal.crear(pedido(), CLAVE, 'super-1')),
      ).toMatchObject({
        status: 409,
        cuerpo: { code: 'DISTRIBUTOR_SLUG_TAKEN' },
      });
      const resultado = await vinculo;

      expect(firebase.deleteUser).toHaveBeenCalledWith('fb-1');
      expect(resultado).toBeInstanceOf(ConflictException);
      expect(vinculados.has('fb-1')).toBe(false);
    });

    it('si el vínculo tomó el lock antes, la compensación la ve ligada y no la borra', async () => {
      slugTomadoEnLaCarrera();
      let soltarVinculo!: () => void;
      const vinculoEnCurso = base.transaction(async (tx) => {
        await asegurarUidVinculable(
          tx as EntityManager,
          redisDeLaLimpieza,
          'fb-1',
        );
        await new Promise<void>((listo) => (soltarVinculo = listo));
        vinculados.add('fb-1');
      });
      await tics();
      const alta = respuestaDe(
        conLimpiezaReal.crear(pedido(), CLAVE, 'super-1'),
      );
      await tics(30);
      expect(firebase.deleteUser).not.toHaveBeenCalled();
      soltarVinculo();
      await vinculoEnCurso;

      expect((await alta).status).toBe(409);
      expect(firebase.deleteUser).not.toHaveBeenCalled();
      expect(vinculados.has('fb-1')).toBe(true);
    });
  });

  describe('opciones', () => {
    it('devuelve los planes con sus módulos en el orden del catálogo, y el catálogo', async () => {
      filas = {
        'FROM "platform_plan" p': [
          {
            plan_code: 'trial',
            name: 'Prueba',
            trial_days: 30,
            limits: { maxDrivers: 3 },
            modules: ['express', 'chat', 'viejo'],
          },
          {
            plan_code: 'basic',
            name: 'Básico',
            trial_days: null,
            limits: { maxDrivers: 10 },
            modules: [],
          },
        ],
      };
      const r = await servicio.opciones();
      expect(r.plans).toEqual([
        {
          code: 'trial',
          name: 'Prueba',
          trialDays: 30,
          limits: { maxDrivers: 3 },
          modules: ['express', 'chat'],
        },
        {
          code: 'basic',
          name: 'Básico',
          trialDays: null,
          limits: { maxDrivers: 10 },
          modules: [],
        },
      ]);
      expect(r.modules).toHaveLength(11);
      expect(r.modules).toContainEqual({
        key: 'chat',
        label: 'Mensajes con clientes y choferes',
      });
      expect(sqlDe(consultas, 'FROM "platform_plan" p')?.[0]).toContain(
        'p."deleted_at" IS NULL',
      );
    });
  });

  describe('historial', () => {
    it('devuelve las altas con quién las hizo', async () => {
      filas['FROM "onboarding_run" o'] = [
        {
          onboarding_id: 'alta-1',
          distributor_id: 'emp-1',
          status: 'completed',
          request: pedido(),
          templates_applied: [],
          error: null,
          created_by: 'super-1',
          created_by_name: ' Ana ',
          created_at: '2026-12-02T10:00:00Z',
        },
        {
          onboarding_id: 'alta-2',
          distributor_id: null,
          status: 'failed',
          request: pedido(),
          templates_applied: [],
          error: 'FIREBASE_UNAVAILABLE',
          created_by: 'super-2',
          created_by_name: null,
          created_at: new Date('2026-12-01T10:00:00Z'),
        },
      ];
      filas['count(*)::int'] = [{ total: 9 }];
      const r = await servicio.historial(2, 4);
      expect(r).toMatchObject({ total: 9, limit: 2, offset: 4 });
      expect(r.data[0]).toEqual({
        onboardingId: 'alta-1',
        status: 'completed',
        distributorId: 'emp-1',
        companyName: 'Gas del Sur',
        slug: 'gas-del-sur',
        planCode: 'trial',
        firstAdminEmail: 'ana@gasdelsur.com',
        applied: [],
        error: null,
        createdBy: { id: 'super-1', name: 'Ana' },
        createdAt: new Date('2026-12-02T10:00:00Z'),
      });
      expect(r.data[1].createdBy.name).toBe('Administrador general');
      expect(sqlDe(consultas, 'LIMIT $1 OFFSET $2')?.[1]).toEqual([2, 4]);
    });
  });
});

describe('OnboardingController (fino: delega en el servicio)', () => {
  it('pasa el cuerpo, la clave y quién lo pide', async () => {
    const servicio = {
      crear: jest.fn().mockResolvedValue('alta'),
      validar: jest.fn().mockResolvedValue('validacion'),
      historial: jest.fn().mockResolvedValue('historial'),
      opciones: jest.fn().mockResolvedValue('opciones'),
    };
    const c = new OnboardingController(servicio as never);
    expect(await c.crear(pedido(), CLAVE, 'super-1')).toBe('alta');
    expect(servicio.crear).toHaveBeenCalledWith(pedido(), CLAVE, 'super-1');
    expect(await c.validar({})).toBe('validacion');
    expect(await c.opciones()).toBe('opciones');
    expect(await c.historial({ limit: 5, offset: 10 })).toBe('historial');
    expect(servicio.historial).toHaveBeenCalledWith(5, 10);
  });
});

describe('DTO del alta guiada', () => {
  const OPCIONES = { whitelist: true, forbidNonWhitelisted: true };
  const rutas = async (Clase: new () => object, cuerpo: object) => {
    const aplanar = (
      errores: Awaited<ReturnType<typeof validate>>,
      ruta: string,
    ): string[] =>
      errores.flatMap((e) => [
        ...(e.constraints ? [`${ruta}${e.property}`] : []),
        ...aplanar(e.children ?? [], `${ruta}${e.property}.`),
      ]);
    return aplanar(
      await validate(plainToInstance(Clase, cuerpo), OPCIONES),
      '',
    );
  };

  it('normaliza nombre, CUIT y correos', async () => {
    const dto = plainToInstance(CreateOnboardingDto, {
      company: {
        name: '  Gas   del Sur ',
        legalName: ' Gas del Sur  SRL',
        taxId: '30-71234567-8',
        slug: 'gas-del-sur',
        email: ' Contacto@GasDelSur.com ',
        phone: ' +54 9 3764 000000 ',
      },
      firstAdmin: { fullName: ' Ana   Pérez ', email: 'ANA@gasdelsur.com' },
      plan: { code: 'trial', trialDays: 15 },
      templates: { catalog: '70822358-a68b-44a9-90c6-049d0f0b3318' },
      modules: { chat: true },
      theme: { primaryColor: '#1d4ed8' },
    });
    expect(await validate(dto, OPCIONES)).toEqual([]);
    expect(dto.company).toMatchObject({
      name: 'Gas del Sur',
      legalName: 'Gas del Sur SRL',
      taxId: '30712345678',
      email: 'contacto@gasdelsur.com',
      phone: '+54 9 3764 000000',
    });
    expect(dto.firstAdmin).toEqual({
      fullName: 'Ana Pérez',
      email: 'ana@gasdelsur.com',
    });
  });

  it('lo que no es texto no se transforma y no pasa', async () => {
    expect(
      await rutas(CreateOnboardingDto, {
        company: { name: 7, taxId: 30712345678, slug: 'ok', email: 5 },
        firstAdmin: { fullName: 'Ana', email: 5 },
        plan: { code: 'trial' },
      }),
    ).toEqual([
      'company.name',
      'company.taxId',
      'company.email',
      'firstAdmin.email',
    ]);
  });

  it('exige empresa, primer administrador y plan, y valida cada dato', async () => {
    expect(await rutas(CreateOnboardingDto, {})).toEqual([]);
    expect(
      (await validate(plainToInstance(CreateOnboardingDto, { modules: [] })))
        .map((e) => e.property)
        .sort(),
    ).toEqual(['modules']);
    expect(
      await rutas(CreateOnboardingDto, {
        leadId: 'no-es-uuid',
        company: { name: 'x', slug: 'Con Mayus', taxId: '123', phone: '1' },
        firstAdmin: { fullName: '<b>', email: 'no' },
        plan: { code: 'TRIAL', trialDays: 0 },
        templates: { catalog: 'x', coverageZones: 'y', processParams: 'z' },
        extra: 1,
      }),
    ).toEqual([
      'extra',
      'leadId',
      'company.name',
      'company.taxId',
      'company.slug',
      'company.phone',
      'firstAdmin.fullName',
      'firstAdmin.email',
      'plan.code',
      'plan.trialDays',
      'templates.catalog',
      'templates.coverageZones',
      'templates.processParams',
    ]);
    expect(
      await rutas(CreateOnboardingDto, {
        company: { name: 'Gas', slug: 'gas' },
        firstAdmin: { fullName: 'Ana', email: 'ana@gas.com' },
        plan: { code: 'trial', trialDays: 366 },
      }),
    ).toEqual(['plan.trialDays']);
  });

  it('validate acepta cualquier sección suelta', async () => {
    expect(await rutas(ValidateOnboardingDto, {})).toEqual([]);
    expect(
      await rutas(ValidateOnboardingDto, {
        company: { name: 'Gas', slug: 'g' },
      }),
    ).toEqual(['company.slug']);
  });

  it('historial: límites de la paginación', async () => {
    const q = plainToInstance(OnboardingHistoryQueryDto, {
      limit: '5',
      offset: '10',
    });
    expect(await validate(q)).toEqual([]);
    expect(q).toMatchObject({ limit: 5, offset: 10 });
    expect(plainToInstance(OnboardingHistoryQueryDto, {})).toMatchObject({
      limit: 20,
      offset: 0,
    });
    expect(
      await rutas(OnboardingHistoryQueryDto, { limit: '101', offset: '-1' }),
    ).toEqual(['limit', 'offset']);
  });
});

/**
 * La migración 420 y las entidades dicen lo mismo: los nombres y las
 * expresiones son los que compara `migration:generate`. Sin base: se leen las
 * sentencias.
 */
const runner = (a: string[]) =>
  ({
    query: (sql: string) => {
      a.push(sql);
      return Promise.resolve();
    },
  }) as unknown as QueryRunner;

describe('migración 420: plantillas y registro del alta guiada', () => {
  const arriba: string[] = [];
  const abajo: string[] = [];
  /** Lo que deja la 451 encima de la 420. */
  const arriba451: string[] = [];

  beforeAll(async () => {
    const migracion = new AltaGuiadaYPlantillas1795000000420();
    await migracion.up(runner(arriba));
    await migracion.down(runner(abajo));
    await new AltaGuiadaIntentoPendienteYAdmin1795000000451().up(
      runner(arriba451),
    );
  });

  it('cada CHECK de las entidades está en la migración con su nombre y su expresión (la última definición manda)', () => {
    const checks = getMetadataArgsStorage().checks.filter(
      (c) => c.target === PlatformTemplate || c.target === OnboardingRun,
    );
    expect(checks.map((c) => c.name).sort()).toEqual([
      'CHK_onboarding_run_admin',
      'CHK_onboarding_run_empresa',
      'CHK_onboarding_run_error',
      'CHK_onboarding_run_estado',
      'CHK_onboarding_run_huella',
      'CHK_onboarding_run_pedido',
      'CHK_onboarding_run_plantillas',
      'CHK_platform_template_contenido',
      'CHK_platform_template_nombre',
      'CHK_platform_template_region',
      'CHK_platform_template_tipo',
      'CHK_platform_template_version',
    ]);
    const sql = [...arriba, ...arriba451].join('\n');
    for (const c of checks) {
      const ultima = sql.lastIndexOf(`CONSTRAINT "${c.name}" CHECK (`);
      expect(ultima).toBeGreaterThanOrEqual(0);
      expect(sql.slice(ultima)).toMatch(
        new RegExp(
          `^CONSTRAINT "${c.name}" CHECK \\(${(c.expression ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`,
        ),
      );
    }
  });

  it('las relaciones apuntan al usuario y a la empresa, con las FK que nombra la migración', () => {
    const relaciones = getMetadataArgsStorage().relations.filter(
      (r) => r.target === PlatformTemplate || r.target === OnboardingRun,
    );
    expect(
      relaciones.map((r) => [
        r.propertyName,
        (r.type as () => unknown)(),
        r.options.onDelete,
      ]),
    ).toEqual([
      ['createdByUser', User, 'SET NULL'],
      ['updatedByUser', User, 'SET NULL'],
      ['distributor', Distributor, 'RESTRICT'],
      ['adminUser', User, 'RESTRICT'],
      ['createdByUser', User, 'RESTRICT'],
    ]);
    const fks = getMetadataArgsStorage()
      .joinColumns.filter(
        (j) => j.target === PlatformTemplate || j.target === OnboardingRun,
      )
      .map((j) => j.foreignKeyConstraintName);
    expect(fks).toHaveLength(5);
    for (const fk of fks) {
      expect(arriba.join('\n')).toContain(`ADD CONSTRAINT "${fk}" FOREIGN KEY`);
      expect(abajo.join('\n')).toContain(`DROP CONSTRAINT "${fk}"`);
    }
    const porOmision = getMetadataArgsStorage().columns.find(
      (c) =>
        c.target === OnboardingRun && c.propertyName === 'templatesApplied',
    );
    expect((porOmision?.options.default as () => string)()).toBe(`'[]'`);
  });

  it('el nombre no se repite por tipo entre las vigentes y la clave de idempotencia es única', () => {
    const sql = arriba.join('\n');
    expect(sql).toContain(
      `CREATE UNIQUE INDEX "UQ_platform_template_nombre_vigente" ON "platform_template" ("kind", lower(btrim("name"))) WHERE "deleted_at" IS NULL`,
    );
    expect(sql).toContain(
      `CREATE UNIQUE INDEX "UQ_onboarding_run_idempotency_key" ON "onboarding_run" ("idempotency_key")`,
    );
    expect(sql).toContain(
      `ALTER TABLE "distributor_subscription" ADD "trial_ends_at" TIMESTAMP WITH TIME ZONE`,
    );
  });

  it('el down deshace todo lo que crea el up', () => {
    const sql = abajo.join('\n');
    expect(sql).toContain('DROP TABLE "onboarding_run"');
    expect(sql).toContain('DROP TABLE "platform_template"');
    expect(sql).toContain(
      'ALTER TABLE "distributor_subscription" DROP COLUMN "trial_ends_at"',
    );
    expect(abajo).toHaveLength(arriba.length);
  });
});

describe('migración 451: intento pendiente y admin del alta completa', () => {
  const arriba: string[] = [];
  const abajo: string[] = [];

  beforeAll(async () => {
    const migracion = new AltaGuiadaIntentoPendienteYAdmin1795000000451();
    await migracion.up(runner(arriba));
    await migracion.down(runner(abajo));
  });

  it('antes de agregar CHK_onboarding_run_admin falla con la cantidad de filas que no lo cumplen', () => {
    const control = arriba.findIndex((q) => q.includes('RAISE EXCEPTION'));
    const admin = arriba.findIndex((q) =>
      q.includes('ADD CONSTRAINT "CHK_onboarding_run_admin"'),
    );
    expect(control).toBe(0);
    expect(admin).toBeGreaterThan(control);
    expect(arriba[control]).toContain(
      `WHERE ("status" = 'completed') <> ("admin_user_id" IS NOT NULL)`,
    );
    expect(arriba[control]).not.toMatch(/UPDATE|DELETE/);
  });

  it('el estado admite pending y suma el proceso de limpieza', () => {
    const sql = arriba.join('\n');
    expect(sql).toContain(
      `ALTER TABLE "onboarding_run" DROP CONSTRAINT "CHK_onboarding_run_estado"`,
    );
    expect(sql).toContain(
      `ADD CONSTRAINT "CHK_onboarding_run_estado" CHECK ("status" IN ('pending', 'completed', 'failed'))`,
    );
    expect(sql).toContain(
      `ALTER TYPE "process_run_process_enum" ADD VALUE IF NOT EXISTS 'onboarding_cleanup'`,
    );
  });

  it('el down vuelve a los dos estados y no deja pasar intentos pending', () => {
    expect(abajo[0]).toContain(`WHERE "status" = 'pending'`);
    expect(abajo[0]).toContain('RAISE EXCEPTION');
    const sql = abajo.join('\n');
    expect(sql).toContain('DROP CONSTRAINT "CHK_onboarding_run_admin"');
    expect(sql).toContain(
      `ADD CONSTRAINT "CHK_onboarding_run_estado" CHECK ("status" IN ('completed', 'failed'))`,
    );
  });
});
