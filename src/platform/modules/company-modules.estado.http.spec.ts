import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  VERSION_NEUTRAL,
  VersioningType,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import type { Server } from 'http';
import request from 'supertest';
import type { DataSource } from 'typeorm';
import { RoleType } from '../../common/constants/role-type.enum';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { GlobalExceptionFilter } from '../../common/filters/global-exception.filter';
import { RolesGuard } from '../../common/guards/roles.guard';
import { crearValidationPipe } from '../../common/validation/validation-pipe';
import type { DistributorService } from '../../distributor/distributor.service';
import { DistributorStatus } from '../../distributor/entities/distributor.entity';
import type { ExpressSettingsService } from '../../distributor/express-settings.service';
import type { ProcessConfigService } from '../../distributor/process-config.service';
import type {
  PausasDeProcesos,
  PausaVigente,
} from '../../process-run/control/pausas-de-procesos';
import { ProcessName } from '../../process-run/domain/process-catalog';
import type { AccesoDeLaEmpresa } from '../access/acceso-de-la-empresa.service';
import { MODULOS, MODULOS_POR_PLAN } from './catalogo-de-modulos';
import { CompanyModulesController } from './company-modules.controller';
import { PlatformProcessesService } from '../application/platform-processes.service';
import {
  CompanyModulesV3Controller,
  PlatformModulesV3Controller,
  PlatformProcessListV3Controller,
} from '../presentation/platform-monitor-v3.controller';
import { CompanyModulesService } from './company-modules.service';
import type { OwnModuleV3Dto } from './dto/modules.dto';
import { EstadoDeLosModulos } from './estado-de-los-modulos.service';
import type { ModulosDeLaEmpresaRepository } from './modulos-de-la-empresa.repository';

const A = 'empresa-a';
const B = 'empresa-b';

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
    // Como el guard real: la distribuidora sale del perfil, no de lo que pida el cliente.
    req.distributorId = req.headers['x-perfil'] as string;
    return true;
  }
}

/**
 * `GET /v3/company/modules` con el servicio y el estado de los módulos reales
 * (DISENO-OBSERVABILIDAD §7.2, §7.5 y §7.8): lo que recibe el administrador de
 * una empresa nunca trae datos técnicos ni nada de otra empresa.
 */
describe('GET /v3/company/modules: el estado de los módulos que ve la empresa', () => {
  let app: INestApplication<Server>;
  let pausas: PausaVigente[];
  /** Filas de `process_company_state` por empresa. */
  let estados: Record<string, Array<Record<string, unknown>>>;
  const consulta = jest.fn();
  const resumenV3 = jest.fn();
  const EMPRESA = '11111111-1111-4111-8111-111111111111';

  beforeAll(async () => {
    const estadoDeModulos = new EstadoDeLosModulos(
      { query: consulta } as unknown as DataSource,
      {
        vigentes: () => Promise.resolve(pausas),
      } as unknown as PausasDeProcesos,
      {
        obtener: () => Promise.resolve({ enabled: 1, runHour: 9, cronHour: 6 }),
      } as unknown as ProcessConfigService,
    );
    const servicio = new CompanyModulesService(
      {
        fotoDelPlan: () =>
          Promise.resolve({
            planCode: 'full',
            modules: [...MODULOS_POR_PLAN.full],
          }),
        excepciones: () => Promise.resolve([]),
        pendientes: () => Promise.resolve(0),
      } as unknown as ModulosDeLaEmpresaRepository,
      {
        findOne: (id: string) =>
          Promise.resolve({
            distributorId: id,
            status: DistributorStatus.ACTIVE,
          }),
      } as unknown as DistributorService,
      {} as unknown as AccesoDeLaEmpresa,
      {
        obtener: () => Promise.resolve({ enabled: 1, runHour: 9, cronHour: 6 }),
      } as unknown as ProcessConfigService,
      {
        obtener: () => Promise.resolve({ enabled: true }),
      } as unknown as ExpressSettingsService,
      { emit: jest.fn() } as unknown as EventEmitter2,
      estadoDeModulos,
    );
    const modulo = await Test.createTestingModule({
      controllers: [
        CompanyModulesController,
        CompanyModulesV3Controller,
        PlatformModulesV3Controller,
        PlatformProcessListV3Controller,
      ],
      providers: [
        { provide: CompanyModulesService, useValue: servicio },
        { provide: PlatformProcessesService, useValue: { resumenV3 } },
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
    pausas = [];
    estados = { [A]: [], [B]: [] };
    consulta.mockReset();
    consulta.mockImplementation((_sql: string, [id]: [string]) =>
      Promise.resolve(estados[id] ?? []),
    );
  });

  const pedir = (rol: RoleType | null, perfil?: string) => {
    const r = request(app.getHttpServer()).get('/api/v3/company/modules');
    if (rol) r.set('Authorization', 'Bearer x').set('x-rol', rol);
    if (perfil) r.set('x-perfil', perfil);
    return r;
  };
  const de = (cuerpo: unknown, key: string) =>
    (cuerpo as OwnModuleV3Dto[]).find((m) => m.key === key)!;

  it('200: cada módulo trae su estado en lenguaje de negocio', async () => {
    estados[A] = [
      {
        process: ProcessName.REPURCHASE_ANTICIPATE,
        last_status: 'ok',
        last_run_at: new Date(),
        last_ok_at: new Date(),
        circuit_open_until: null,
        last_activity_at: new Date('2026-12-02T12:00:05Z'),
        last_activity_counters: { invited: 12 },
      },
    ];
    const r = await pedir(RoleType.ADMIN, A).expect(200);
    expect((r.body as OwnModuleV3Dto[]).map((m) => m.key)).toEqual([
      ...MODULOS,
    ]);
    expect(de(r.body, 'repurchase')).toEqual({
      key: 'repurchase',
      label: 'Recompra anticipada',
      enabled: true,
      effective: true,
      status: {
        state: 'working',
        lastActivity: {
          at: '2026-12-02T12:00:05.000Z',
          summary: '12 invitaciones enviadas',
        },
        nextAt: expect.stringMatching(/T12:00:00\.000Z$/) as string,
        message: null,
      },
    });
  });

  it('la empresa nunca ve error, traceId, runId, instance ni el motivo interno, aunque el proceso falle y esté en pausa', async () => {
    estados[A] = Object.values(ProcessName).map((process) => ({
      process,
      last_status: 'failed',
      last_run_at: new Date(),
      last_ok_at: null,
      last_error: 'ECONNREFUSED 10.0.0.5:5432',
      circuit_open_until: new Date(Date.now() + 60_000),
      consecutive_failures: 5,
      last_activity_at: new Date('2026-12-01T12:00:05Z'),
      last_activity_counters: { invited: 3, errors: 2 },
      run_id: 'run-secreto',
      trace_id: 'traza-secreta',
      instance: 'host:123',
    }));
    pausas = [
      {
        controlId: 'c1',
        process: ProcessName.REPURCHASE_ANTICIPATE,
        distributorId: A,
        reason: 'MOTIVO INTERNO: deuda con el proveedor',
        publicMessage: 'Estamos en mantenimiento',
        until: null,
        updatedBy: 'super-1',
        updatedAt: new Date(),
      },
    ];
    const r = await pedir(RoleType.ADMIN, A).expect(200);
    expect(de(r.body, 'repurchase').status).toEqual({
      state: 'paused',
      lastActivity: {
        at: '2026-12-01T12:00:05.000Z',
        summary: '3 invitaciones enviadas',
      },
      nextAt: null,
      message: 'Estamos en mantenimiento',
    });
    const claves = new Set<string>();
    const recorrer = (v: unknown): void => {
      if (Array.isArray(v)) return v.forEach(recorrer);
      if (v && typeof v === 'object') {
        for (const [k, hijo] of Object.entries(v)) {
          claves.add(k);
          recorrer(hijo);
        }
      }
    };
    recorrer(r.body);
    expect([...claves].sort()).toEqual([
      'at',
      'effective',
      'enabled',
      'key',
      'label',
      'lastActivity',
      'message',
      'nextAt',
      'state',
      'status',
      'summary',
    ]);
    expect(r.text).not.toMatch(
      /error|traceId|trace_id|runId|run_id|instance|reason|MOTIVO|ECONNREFUSED|secret|host:123|super-1|circuit|consecutive|repurchase_anticipate/i,
    );
  });

  it('otra distribuidora: A no ve la pausa ni la actividad de B, y sólo se lee lo de A', async () => {
    estados[B] = [
      {
        process: ProcessName.REPURCHASE_ANTICIPATE,
        last_status: 'ok',
        last_run_at: new Date(),
        last_ok_at: new Date(),
        circuit_open_until: null,
        last_activity_at: new Date('2026-12-02T12:00:05Z'),
        last_activity_counters: { invited: 99 },
      },
    ];
    pausas = [
      {
        controlId: 'c2',
        process: ProcessName.REPURCHASE_ANTICIPATE,
        distributorId: B,
        reason: 'Pausa de la empresa B',
        publicMessage: 'Mensaje sólo para B',
        until: null,
        updatedBy: 'super-1',
        updatedAt: new Date(),
      },
    ];
    const r = await pedir(RoleType.ADMIN, A).expect(200);
    expect(de(r.body, 'repurchase').status).toMatchObject({
      state: 'working',
      lastActivity: null,
      message: null,
    });
    expect(r.text).not.toContain('Mensaje sólo para B');
    expect(r.text).not.toContain('99');
    expect(consulta.mock.calls.map(([, v]) => v as unknown)).toEqual([[A]]);

    const deB = await pedir(RoleType.ADMIN, B).expect(200);
    expect(de(deB.body, 'repurchase').status).toMatchObject({
      state: 'paused',
      message: 'Mensaje sólo para B',
    });
  });

  it('401 sin token; 403 chofer y cliente', async () => {
    await pedir(null).expect(401);
    await pedir(RoleType.DELIVERY, A).expect(403);
    await pedir(RoleType.CUSTOMER, A).expect(403);
    expect(consulta).not.toHaveBeenCalled();
  });

  it('400: sin distribuidora en la sesión', async () => {
    await pedir(RoleType.SUPER_ADMIN).expect(400);
  });

  it('la v2 queda como estaba: sin `status` y sin leer el estado de los procesos', async () => {
    const r = await request(app.getHttpServer())
      .get('/api/v2/company/modules')
      .set('Authorization', 'Bearer x')
      .set('x-rol', RoleType.ADMIN)
      .set('x-perfil', A)
      .expect(200);
    expect(de(r.body, 'repurchase')).toEqual({
      key: 'repurchase',
      label: 'Recompra anticipada',
      enabled: true,
      effective: true,
    });
    expect(consulta).not.toHaveBeenCalled();
  });

  describe('GET /v3/platform/companies/:id/modules', () => {
    const pedirDePlataforma = (rol: RoleType | null, id = EMPRESA) => {
      const r = request(app.getHttpServer()).get(
        `/api/v3/platform/companies/${id}/modules`,
      );
      if (rol) r.set('Authorization', 'Bearer x').set('x-rol', rol);
      return r;
    };

    it('200: cada módulo con su operación en esa empresa', async () => {
      estados[EMPRESA] = [
        {
          process: ProcessName.REPURCHASE_ANTICIPATE,
          last_status: 'failed',
          last_run_at: new Date('2026-12-02T12:00:00Z'),
          last_ok_at: null,
          circuit_open_until: null,
          last_activity_at: null,
          last_activity_counters: null,
        },
      ];
      const r = await pedirDePlataforma(RoleType.SUPER_ADMIN).expect(200);
      const recompra = (
        r.body as Array<{ key: string; operation: { health: string } | null }>
      ).find((m) => m.key === 'repurchase');
      expect(recompra).toMatchObject({
        inPlan: true,
        operation: { health: 'failed' },
      });
      expect(consulta.mock.calls.map(([, v]) => v as unknown)).toEqual([
        [EMPRESA],
      ]);
    });

    it('400 INVALID_ID: la empresa no es un UUID', async () => {
      const r = await pedirDePlataforma(
        RoleType.SUPER_ADMIN,
        'no-es-uuid',
      ).expect(400);
      expect(r.body).toMatchObject({ code: 'INVALID_ID' });
    });

    it('401 sin token; 403 admin de empresa, chofer y cliente', async () => {
      await pedirDePlataforma(null).expect(401);
      await pedirDePlataforma(RoleType.ADMIN).expect(403);
      await pedirDePlataforma(RoleType.DELIVERY).expect(403);
      await pedirDePlataforma(RoleType.CUSTOMER).expect(403);
      expect(consulta).not.toHaveBeenCalled();
    });
  });

  describe('GET /v3/platform/processes', () => {
    const pedirListado = (rol: RoleType | null) => {
      const r = request(app.getHttpServer()).get('/api/v3/platform/processes');
      if (rol) r.set('Authorization', 'Bearer x').set('x-rol', rol);
      return r;
    };

    it('200: el listado del monitor', async () => {
      resumenV3.mockResolvedValue({ items: [], alerts: 0, generatedAt: null });
      const r = await pedirListado(RoleType.SUPER_ADMIN).expect(200);
      expect(r.body).toEqual({ items: [], alerts: 0, generatedAt: null });
    });

    it('401 sin token; 403 admin de empresa, chofer y cliente', async () => {
      await pedirListado(null).expect(401);
      await pedirListado(RoleType.ADMIN).expect(403);
      await pedirListado(RoleType.DELIVERY).expect(403);
      await pedirListado(RoleType.CUSTOMER).expect(403);
      expect(resumenV3).not.toHaveBeenCalled();
    });
  });
});
