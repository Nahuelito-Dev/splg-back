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
import type { DataSource } from 'typeorm';
import { RoleType } from '../common/constants/role-type.enum';
import type { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { conCodigo } from '../common/errors/con-codigo';
import { GlobalExceptionFilter } from '../common/filters/global-exception.filter';
import { RolesGuard } from '../common/guards/roles.guard';
import { crearValidationPipe } from '../common/validation/validation-pipe';
import type { DistributorService } from '../distributor/distributor.service';
import type { AccesoDeLaEmpresa } from '../platform/access/acceso-de-la-empresa.service';
import type { RedisService } from '../redis/redis.service';
import { ControlDeProcesos } from './control/control-de-procesos.service';
import type { PausasDeProcesos } from './control/pausas-de-procesos';
import type { ProcesosEjecutables } from './control/procesos-ejecutables';
import { ProcessName } from './domain/process-catalog';
import { EmpresasParaProceso } from './empresas-para-proceso';
import type { EstadoPorEmpresaService } from './por-empresa/estado-por-empresa.service';
import { MonitorDeProcesos } from './por-empresa/monitor-de-procesos.service';
import {
  PlatformProcessesController,
  ProcessRunCompaniesController,
} from './platform-processes.controller';
import { esCorridaManual, pedidoManual } from './process-run.context';
import { ProcessRunService } from './process-run.service';
import { RedisEnMemoria } from './testing/empresas-de-prueba';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const NADIE = '99999999-9999-4999-8999-999999999999';
const RUN = '6b1e2a40-9c3d-4e5f-8a7b-1c2d3e4f5a6b';
const MOTIVO = 'Prueba: el proveedor está caído';

/** Lo que hace el `AuthGuard` real: sin token, 401; con token, el usuario del rol pedido. */
class AuthDePrueba implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (!req.headers.authorization) {
      throw new UnauthorizedException('Sin token o token inválido');
    }
    const rol = req.headers['x-rol'] as RoleType;
    req.user = { user_id: 'super-1', role: rol } as AuthenticatedUser;
    req.distributorId =
      rol === RoleType.SUPER_ADMIN
        ? null
        : (req.headers['x-distributor'] as string);
    return true;
  }
}

type Metodo = 'get' | 'post' | 'put' | 'delete';

/**
 * Matriz HTTP de los endpoints de O2 y O3 (DISENO-OBSERVABILIDAD §7.1 y §7.5)
 * con el guard de roles, el pipe de validación y el filtro global reales, y el
 * `ControlDeProcesos` real sobre base, Redis y procesos de prueba: cada código
 * sale de la regla que lo produce.
 */
describe('Endpoints del monitor O2 y O3: /v3/platform/processes/:process… y /v3/process-runs/:runId/companies', () => {
  let app: INestApplication<Server>;
  let redis: RedisEnMemoria & {
    setIfAbsent: (clave: string, ttl: number) => Promise<boolean>;
  };
  /** Pausas vigentes: `proceso` (entero) o `proceso:empresa`. */
  let enPausa: Set<string>;
  let corriendo: boolean;
  let sinModulo: Set<string>;
  let corridas: Array<{
    proceso: ProcessName;
    manual: boolean;
    pedido: unknown;
  }>;
  const consulta = jest.fn();
  const invalidar = jest.fn();
  const cerrarEspejo = jest.fn();
  const monitor = {
    ficha: jest.fn(),
    empresas: jest.fn(),
    empresasDeLaCorrida: jest.fn(),
  };

  beforeAll(async () => {
    const dataSource = { query: consulta, manager: { query: consulta } };
    const pausas = {
      invalidar,
      delProceso: (p: ProcessName) =>
        Promise.resolve(enPausa.has(p) ? { process: p } : null),
      deLaEmpresa: (p: ProcessName, d: string) =>
        Promise.resolve(enPausa.has(`${p}:${d}`) ? { process: p } : null),
    };
    const ejecutables = {
      de: (proceso: ProcessName) =>
        proceso === ProcessName.STOCK_LOW_ALERT
          ? null
          : () => {
              corridas.push({
                proceso,
                manual: esCorridaManual(),
                pedido: pedidoManual(),
              });
              return Promise.resolve();
            },
    };
    const distribuidoras = {
      findOne: (id: string) =>
        id === A || id === B
          ? Promise.resolve({ distributorId: id })
          : Promise.reject(
              new NotFoundException('Distribuidora no encontrada'),
            ),
    };
    const acceso = {
      calcular: (id: string) =>
        Promise.resolve({
          modulos: new Set(sinModulo.has(id) ? [] : ['repurchase']),
        }),
    };
    const servicioDeCorridas = {
      estaCorriendo: () => Promise.resolve(corriendo),
      existe: () => Promise.resolve(true),
    };
    const modulo = await Test.createTestingModule({
      controllers: [PlatformProcessesController, ProcessRunCompaniesController],
      providers: [
        { provide: MonitorDeProcesos, useValue: monitor },
        { provide: ProcessRunService, useValue: servicioDeCorridas },
        {
          provide: ControlDeProcesos,
          useFactory: () =>
            new ControlDeProcesos(
              dataSource as unknown as DataSource,
              pausas as unknown as PausasDeProcesos,
              ejecutables as unknown as ProcesosEjecutables,
              distribuidoras as unknown as DistributorService,
              acceso as unknown as AccesoDeLaEmpresa,
              {
                get: (c: string) => redis.get(c),
                del: (c: string) => redis.del(c),
                setIfAbsent: (c: string, ttl: number) =>
                  redis.setIfAbsent(c, ttl),
              } as unknown as RedisService,
              servicioDeCorridas as unknown as ProcessRunService,
              {
                cerrarCircuito: cerrarEspejo,
              } as unknown as EstadoPorEmpresaService,
            ),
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
    jest.clearAllMocks();
    const base = new RedisEnMemoria();
    redis = Object.assign(base, {
      setIfAbsent: (clave: string) => {
        if (base.valores.has(clave)) return Promise.resolve(false);
        base.valores.set(clave, '1');
        return Promise.resolve(true);
      },
    });
    enPausa = new Set();
    sinModulo = new Set();
    corriendo = false;
    corridas = [];
    consulta.mockImplementation((sql: string, v: unknown[]) => {
      if (sql.includes('INSERT INTO "process_control"')) {
        return Promise.resolve([
          {
            process: v[0],
            distributor_id: v[1],
            reason: v[2],
            public_message: v[3],
            paused_until: v[4],
            updated_by: v[5],
            updated_at: new Date('2026-12-02T12:00:00Z'),
          },
        ]);
      }
      // Reanudar: `UPDATE … RETURNING` devuelve `[filas, cantidad]`.
      const [proceso, empresa] = v as [string, string | null];
      const clave = empresa ? `${proceso}:${empresa}` : proceso;
      return Promise.resolve(
        enPausa.has(clave) ? [[{ paused_until: null }], 1] : [[], 0],
      );
    });
    monitor.ficha.mockResolvedValue({ process: 'repurchase_anticipate' });
    monitor.empresas.mockResolvedValue({ items: [], total: 0 });
    monitor.empresasDeLaCorrida.mockResolvedValue({ runId: RUN, items: [] });
  });

  const pedir = (
    metodo: Metodo,
    ruta: string,
    rol: RoleType | null,
    cuerpo?: object,
    tenant?: string,
  ) => {
    const r = request(app.getHttpServer())[metodo](`/api/v3${ruta}`);
    if (rol) r.set('Authorization', 'Bearer x').set('x-rol', rol);
    if (tenant) r.set('x-distributor', tenant);
    return cuerpo ? r.send(cuerpo) : r;
  };
  const como = (metodo: Metodo, ruta: string, cuerpo?: object) =>
    pedir(metodo, ruta, RoleType.SUPER_ADMIN, cuerpo);

  const RECOMPRA = `/platform/processes/${ProcessName.REPURCHASE_ANTICIPATE}`;
  const FLOTA = `/platform/processes/${ProcessName.FLEET_ALERTS}`;

  /** Todas las operaciones: ninguna es de una empresa. */
  const OPERACIONES: Array<[string, Metodo, string, object | undefined]> = [
    ['GET :process', 'get', RECOMPRA, undefined],
    ['GET :process/companies', 'get', `${RECOMPRA}/companies`, undefined],
    ['POST :process/run', 'post', `${RECOMPRA}/run`, {}],
    ['PUT :process/pause', 'put', `${RECOMPRA}/pause`, { reason: MOTIVO }],
    ['DELETE :process/pause', 'delete', `${RECOMPRA}/pause`, undefined],
    [
      'POST :process/companies/:id/circuit/reset',
      'post',
      `${RECOMPRA}/companies/${A}/circuit/reset`,
      undefined,
    ],
    [
      'GET /process-runs/:runId/companies',
      'get',
      `/process-runs/${RUN}/companies`,
      undefined,
    ],
  ];

  describe('seguridad: sólo el administrador general', () => {
    it.each(OPERACIONES)(
      '401 sin token: %s',
      async (_n, metodo, ruta, cuerpo) => {
        await pedir(metodo, ruta, null, cuerpo).expect(401);
      },
    );

    describe.each([RoleType.ADMIN, RoleType.DELIVERY, RoleType.CUSTOMER])(
      '403 (otra distribuidora): %s de la empresa A',
      (rol) => {
        it.each(OPERACIONES)('%s', async (_n, metodo, ruta, cuerpo) => {
          await pedir(metodo, ruta, rol, cuerpo, A).expect(403);
          expect(consulta).not.toHaveBeenCalled();
          expect(monitor.ficha).not.toHaveBeenCalled();
          expect(monitor.empresas).not.toHaveBeenCalled();
          expect(monitor.empresasDeLaCorrida).not.toHaveBeenCalled();
          expect(corridas).toEqual([]);
        });
      },
    );

    it.each(OPERACIONES.filter(([, , ruta]) => ruta.startsWith(RECOMPRA)))(
      '400 PROCESS_UNKNOWN: %s con un proceso que no existe',
      async (_n, metodo, ruta, cuerpo) => {
        const r = await como(
          metodo,
          ruta.replace(ProcessName.REPURCHASE_ANTICIPATE, 'inventado'),
          cuerpo,
        ).expect(400);
        expect(r.body).toMatchObject({ code: 'PROCESS_UNKNOWN' });
      },
    );
  });

  describe('GET /v3/platform/processes/:process', () => {
    it('200: la ficha', async () => {
      const r = await como('get', RECOMPRA).expect(200);
      expect(r.body).toEqual({ process: 'repurchase_anticipate' });
      expect(monitor.ficha).toHaveBeenCalledWith(
        ProcessName.REPURCHASE_ANTICIPATE,
      );
    });
  });

  describe('GET /v3/platform/processes/:process/companies', () => {
    it('200: con los filtros convertidos y los valores por omisión', async () => {
      await como('get', `${RECOMPRA}/companies`).expect(200);
      expect(monitor.empresas).toHaveBeenLastCalledWith(
        ProcessName.REPURCHASE_ANTICIPATE,
        { limit: 50, offset: 0 },
      );
      await como(
        'get',
        `${RECOMPRA}/companies?status=circuit_open&limit=10&offset=20`,
      ).expect(200);
      expect(monitor.empresas).toHaveBeenLastCalledWith(
        ProcessName.REPURCHASE_ANTICIPATE,
        { status: 'circuit_open', limit: 10, offset: 20 },
      );
    });

    it.each(['status=roto', 'limit=0', 'limit=101', 'offset=-1', 'extra=1'])(
      '400: %s',
      async (q) => {
        await como('get', `${RECOMPRA}/companies?${q}`).expect(400);
        expect(monitor.empresas).not.toHaveBeenCalled();
      },
    );
  });

  describe('GET /v3/process-runs/:runId/companies', () => {
    it('200: las empresas de la corrida, con el filtro de estado', async () => {
      const r = await como(
        'get',
        `/process-runs/${RUN}/companies?status=failed`,
      ).expect(200);
      expect(r.body).toEqual({ runId: RUN, items: [] });
      expect(monitor.empresasDeLaCorrida).toHaveBeenCalledWith(RUN, 'failed');
    });

    it('400 INVALID_ID: el id no es un UUID', async () => {
      const r = await como('get', '/process-runs/no-es-uuid/companies').expect(
        400,
      );
      expect(r.body).toMatchObject({ code: 'INVALID_ID' });
    });

    it('400: status fuera de la lista', async () => {
      await como('get', `/process-runs/${RUN}/companies?status=never`).expect(
        400,
      );
    });

    it('404 PROCESS_RUN_NOT_FOUND: no existe', async () => {
      monitor.empresasDeLaCorrida.mockRejectedValue(
        conCodigo(
          NotFoundException,
          404,
          'No existe esa corrida',
          'PROCESS_RUN_NOT_FOUND',
        ),
      );
      const r = await como('get', `/process-runs/${RUN}/companies`).expect(404);
      expect(r.body).toMatchObject({ code: 'PROCESS_RUN_NOT_FOUND' });
    });
  });

  describe('PUT /v3/platform/processes/:process/pause', () => {
    it('200: pausa el proceso entero, con quién la puso, e invalida la caché', async () => {
      const r = await como('put', `${RECOMPRA}/pause`, {
        reason: `  ${MOTIVO}  `,
      }).expect(200);
      expect(r.body).toEqual({
        process: ProcessName.REPURCHASE_ANTICIPATE,
        distributorId: null,
        paused: true,
        reason: MOTIVO,
        publicMessage: null,
        until: null,
        updatedBy: 'super-1',
        updatedAt: '2026-12-02T12:00:00.000Z',
      });
      expect(invalidar).toHaveBeenCalled();
    });

    it('200: pausa una empresa con mensaje para ella y vencimiento', async () => {
      const hasta = new Date(Date.now() + 3_600_000).toISOString();
      const r = await como('put', `${RECOMPRA}/pause`, {
        distributorId: A,
        reason: MOTIVO,
        publicMessage: 'Volvemos en una hora',
        until: hasta,
      }).expect(200);
      expect(r.body).toMatchObject({
        distributorId: A,
        publicMessage: 'Volvemos en una hora',
        until: hasta,
      });
    });

    it.each([
      ['sin motivo', {}],
      ['motivo de menos de 10 caracteres', { reason: 'corto' }],
      ['motivo sólo de espacios', { reason: '             ' }],
      ['motivo de más de 300', { reason: 'x'.repeat(301) }],
      ['mensaje vacío', { reason: MOTIVO, publicMessage: '   ' }],
      [
        'mensaje de más de 200',
        { reason: MOTIVO, publicMessage: 'x'.repeat(201) },
      ],
      ['until que no es fecha', { reason: MOTIVO, until: 'mañana' }],
      ['distributorId que no es UUID', { reason: MOTIVO, distributorId: 'x' }],
      ['un campo de más', { reason: MOTIVO, paused: false }],
    ])('400: %s', async (_n, cuerpo) => {
      await como('put', `${RECOMPRA}/pause`, cuerpo).expect(400);
      expect(consulta).not.toHaveBeenCalled();
    });

    it('400 PAUSE_UNTIL_NOT_FUTURE: el vencimiento ya pasó', async () => {
      const r = await como('put', `${RECOMPRA}/pause`, {
        reason: MOTIVO,
        until: '2020-01-01T00:00:00Z',
      }).expect(400);
      expect(r.body).toMatchObject({ code: 'PAUSE_UNTIL_NOT_FUTURE' });
      expect(consulta).not.toHaveBeenCalled();
    });

    it.each([ProcessName.PROCESS_RUN_WATCH, ProcessName.PROCESS_RUN_PURGE])(
      '400 PROCESS_NOT_PAUSABLE: %s es de la propia plataforma',
      async (proceso) => {
        const r = await como('put', `/platform/processes/${proceso}/pause`, {
          reason: MOTIVO,
        }).expect(400);
        expect(r.body).toMatchObject({ code: 'PROCESS_NOT_PAUSABLE' });
      },
    );

    it('400 PROCESS_NOT_PAUSABLE: por empresa en un proceso que no recorre empresas', async () => {
      const r = await como('put', `${FLOTA}/pause`, {
        reason: MOTIVO,
        distributorId: A,
      }).expect(400);
      expect(r.body).toMatchObject({ code: 'PROCESS_NOT_PAUSABLE' });
    });

    it('404 COMPANY_NOT_FOUND: la empresa no existe', async () => {
      const r = await como('put', `${RECOMPRA}/pause`, {
        reason: MOTIVO,
        distributorId: NADIE,
      }).expect(404);
      expect(r.body).toMatchObject({ code: 'COMPANY_NOT_FOUND' });
      expect(consulta).not.toHaveBeenCalled();
    });
  });

  describe('DELETE /v3/platform/processes/:process/pause', () => {
    it('204: reanuda el proceso entero', async () => {
      enPausa.add(ProcessName.REPURCHASE_ANTICIPATE);
      const r = await como('delete', `${RECOMPRA}/pause`).expect(204);
      expect(r.body).toEqual({});
      expect(consulta).toHaveBeenCalledWith(expect.any(String), [
        ProcessName.REPURCHASE_ANTICIPATE,
        null,
        'super-1',
      ]);
      expect(invalidar).toHaveBeenCalled();
    });

    it('204: reanuda sólo la empresa pedida', async () => {
      enPausa.add(`${ProcessName.REPURCHASE_ANTICIPATE}:${A}`);
      await como('delete', `${RECOMPRA}/pause?distributorId=${A}`).expect(204);
    });

    it('404 PROCESS_NOT_PAUSED: reanudar A cuando la pausa es de B (o del proceso entero)', async () => {
      enPausa.add(`${ProcessName.REPURCHASE_ANTICIPATE}:${B}`);
      enPausa.add(ProcessName.CYLINDER_RECOVERY);
      const r = await como(
        'delete',
        `${RECOMPRA}/pause?distributorId=${A}`,
      ).expect(404);
      expect(r.body).toMatchObject({ code: 'PROCESS_NOT_PAUSED' });
      await como('delete', `${RECOMPRA}/pause`).expect(404);
    });

    it('400: distributorId que no es un UUID', async () => {
      await como('delete', `${RECOMPRA}/pause?distributorId=x`).expect(400);
      expect(consulta).not.toHaveBeenCalled();
    });
  });

  describe('POST /v3/platform/processes/:process/run', () => {
    /** Los valores de cada alta en la auditoría de datos (`INSERT INTO "audit"`). */
    const asientosDeAuditoria = (): unknown[][] =>
      (consulta.mock.calls as Array<[string, unknown[]]>)
        .filter(([sql]) => sql.includes('INSERT INTO "audit"'))
        .map(([, valores]) => valores);

    it('202: corre el proceso entero por su método, como corrida manual de quien la pidió', async () => {
      const r = await como('post', `${RECOMPRA}/run`, {}).expect(202);
      expect(r.body).toEqual({
        runId: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
        traceId: expect.any(String) as string,
      });
      expect(corridas).toEqual([
        {
          proceso: ProcessName.REPURCHASE_ANTICIPATE,
          manual: true,
          pedido: {
            runId: (r.body as { runId: string }).runId,
            requestedBy: 'super-1',
            distributorId: null,
            tomado: false,
          },
        },
      ]);
    });

    it('202: el pedido queda en la auditoría con actor, proceso, empresa, motivo y corrida', async () => {
      const r = await como('post', `${RECOMPRA}/run`, {
        distributorId: A,
        reason: '  Prueba: el proveedor volvió  ',
      }).expect(202);
      const { runId } = r.body as { runId: string };
      const asientos = asientosDeAuditoria();
      expect(asientos).toHaveLength(1);
      const v = asientos[0];
      // Cabecera: alta, sin empresa (el motivo es interno), entidad y corrida.
      expect(v[1]).toBe(1);
      expect(v[3]).toBeNull();
      expect(v[4]).toBe('ProcessRun');
      expect(v[5]).toBe(runId);
      expect(JSON.parse(String(v[7]))).toEqual([
        {
          field: 'process',
          old_value: null,
          new_value: ProcessName.REPURCHASE_ANTICIPATE,
        },
        { field: 'distributorId', old_value: null, new_value: A },
        { field: 'requestedBy', old_value: null, new_value: 'super-1' },
        {
          field: 'reason',
          old_value: null,
          new_value: 'Prueba: el proveedor volvió',
        },
      ]);
    });

    it('sin motivo también queda el pedido; si la auditoría falla, no corre y no gasta el enfriamiento', async () => {
      await como('post', `${RECOMPRA}/run`, {}).expect(202);
      const [asiento] = asientosDeAuditoria();
      expect(JSON.parse(String(asiento[7]))).toContainEqual({
        field: 'reason',
        old_value: null,
        new_value: null,
      });
      redis.valores.clear();
      corridas = [];
      consulta.mockRejectedValueOnce(new Error('base caída'));
      await como('post', `${RECOMPRA}/run`, {}).expect(500);
      expect(corridas).toEqual([]);
      expect(redis.valores.size).toBe(0);
    });

    it('202: reintenta sólo la empresa pedida', async () => {
      await como('post', `${RECOMPRA}/run`, {
        distributorId: A,
        reason: 'Prueba de reintento',
      }).expect(202);
      expect(corridas[0].pedido).toMatchObject({ distributorId: A });
    });

    it.each([
      ['distributorId que no es UUID', { distributorId: 'x' }],
      ['motivo de más de 300', { reason: 'x'.repeat(301) }],
      ['un campo de más', { force: true }],
    ])('400: %s', async (_n, cuerpo) => {
      await como('post', `${RECOMPRA}/run`, cuerpo).expect(400);
      expect(corridas).toEqual([]);
    });

    it.each([
      [
        'no está en la lista de los que se corren a mano',
        ProcessName.REPURCHASE_EXPIRY,
      ],
      ['no tiene método registrado', ProcessName.STOCK_LOW_ALERT],
    ])('400 PROCESS_NOT_RUNNABLE: %s', async (_n, proceso) => {
      const r = await como(
        'post',
        `/platform/processes/${proceso}/run`,
        {},
      ).expect(400);
      expect(r.body).toMatchObject({ code: 'PROCESS_NOT_RUNNABLE' });
      expect(corridas).toEqual([]);
    });

    it('400 PROCESS_NOT_RUNNABLE: por empresa en un proceso que sólo se corre entero', async () => {
      const r = await como('post', `${FLOTA}/run`, {
        distributorId: A,
      }).expect(400);
      expect(r.body).toMatchObject({ code: 'PROCESS_NOT_RUNNABLE' });
    });

    it('404 COMPANY_NOT_FOUND: la empresa no existe', async () => {
      const r = await como('post', `${RECOMPRA}/run`, {
        distributorId: NADIE,
      }).expect(404);
      expect(r.body).toMatchObject({ code: 'COMPANY_NOT_FOUND' });
    });

    it('409 MODULE_DISABLED_FOR_COMPANY: la empresa no tiene el módulo', async () => {
      sinModulo.add(A);
      const r = await como('post', `${RECOMPRA}/run`, {
        distributorId: A,
      }).expect(409);
      expect(r.body).toMatchObject({ code: 'MODULE_DISABLED_FOR_COMPANY' });
      expect(corridas).toEqual([]);
    });

    it('409 PROCESS_PAUSED: el proceso entero está en pausa', async () => {
      enPausa.add(ProcessName.REPURCHASE_ANTICIPATE);
      const r = await como('post', `${RECOMPRA}/run`, {}).expect(409);
      expect(r.body).toMatchObject({ code: 'PROCESS_PAUSED' });
      expect(corridas).toEqual([]);
    });

    it('409 PROCESS_PAUSED: la empresa a reintentar está en pausa; otra empresa sí corre', async () => {
      enPausa.add(`${ProcessName.REPURCHASE_ANTICIPATE}:${A}`);
      const r = await como('post', `${RECOMPRA}/run`, {
        distributorId: A,
      }).expect(409);
      expect(r.body).toMatchObject({ code: 'PROCESS_PAUSED' });
      await como('post', `${RECOMPRA}/run`, { distributorId: B }).expect(202);
    });

    it('409 PROCESS_ALREADY_RUNNING: ya hay una corrida en curso (y no gasta el enfriamiento)', async () => {
      corriendo = true;
      const r = await como('post', `${RECOMPRA}/run`, {}).expect(409);
      expect(r.body).toMatchObject({ code: 'PROCESS_ALREADY_RUNNING' });
      expect(corridas).toEqual([]);
      corriendo = false;
      await como('post', `${RECOMPRA}/run`, {}).expect(202);
    });

    it('429 PROCESS_RUN_COOLDOWN: el segundo pedido del mismo proceso antes del minuto; otro proceso no espera', async () => {
      await como('post', `${RECOMPRA}/run`, {}).expect(202);
      const r = await como('post', `${RECOMPRA}/run`, {}).expect(429);
      expect(r.body).toMatchObject({ code: 'PROCESS_RUN_COOLDOWN' });
      expect(corridas).toHaveLength(1);
      await como('post', `${FLOTA}/run`, {}).expect(202);
      expect(corridas).toHaveLength(2);
    });
  });

  describe('POST /v3/platform/processes/:process/companies/:distributorId/circuit/reset', () => {
    const clave = EmpresasParaProceso.claveDelCircuito(
      ProcessName.REPURCHASE_ANTICIPATE,
      A,
    );

    it('204: cierra el cortacircuito abierto y limpia el espejo', async () => {
      redis.valores.set(
        clave,
        JSON.stringify({ fallas: 3, hasta: Date.now() + 60_000 }),
      );
      await como('post', `${RECOMPRA}/companies/${A}/circuit/reset`).expect(
        204,
      );
      expect(redis.valores.has(clave)).toBe(false);
      expect(cerrarEspejo).toHaveBeenCalledWith(
        ProcessName.REPURCHASE_ANTICIPATE,
        A,
      );
    });

    it('404 CIRCUIT_NOT_OPEN: sin fallas, con fallas bajo el umbral o con la espera ya vencida', async () => {
      const ruta = `${RECOMPRA}/companies/${A}/circuit/reset`;
      const r = await como('post', ruta).expect(404);
      expect(r.body).toMatchObject({ code: 'CIRCUIT_NOT_OPEN' });
      redis.valores.set(clave, JSON.stringify({ fallas: 2, hasta: 0 }));
      await como('post', ruta).expect(404);
      redis.valores.set(
        clave,
        JSON.stringify({ fallas: 3, hasta: Date.now() - 1 }),
      );
      await como('post', ruta).expect(404);
      expect(cerrarEspejo).not.toHaveBeenCalled();
    });

    it('404 CIRCUIT_NOT_OPEN: el de otra empresa no se toca', async () => {
      redis.valores.set(
        clave,
        JSON.stringify({ fallas: 3, hasta: Date.now() + 60_000 }),
      );
      await como('post', `${RECOMPRA}/companies/${B}/circuit/reset`).expect(
        404,
      );
      expect(redis.valores.has(clave)).toBe(true);
    });

    it('400 INVALID_ID: la empresa no es un UUID', async () => {
      const r = await como(
        'post',
        `${RECOMPRA}/companies/no-es-uuid/circuit/reset`,
      ).expect(400);
      expect(r.body).toMatchObject({ code: 'INVALID_ID' });
    });
  });
});
