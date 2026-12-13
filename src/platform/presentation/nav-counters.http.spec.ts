import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  VERSION_NEUTRAL,
  VersioningType,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import type { Request } from 'express';
import type { Server } from 'http';
import request from 'supertest';
import { FindOperator } from 'typeorm';
import { PermissionGuard } from '../../admin/guards/permission.guard';
import { StaffPermissionsService } from '../../admin/staff-permissions.service';
import { RoleType } from '../../common/constants/role-type.enum';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { GlobalExceptionFilter } from '../../common/filters/global-exception.filter';
import { RolesGuard } from '../../common/guards/roles.guard';
import { crearValidationPipe } from '../../common/validation/validation-pipe';
import { DistributorService } from '../../distributor/distributor.service';
import { DistributorStatus } from '../../distributor/entities/distributor.entity';
import { PausasDeProcesos } from '../../process-run/control/pausas-de-procesos';
import {
  ProcessHealth,
  ProcessName,
} from '../../process-run/domain/process-catalog';
import { MonitorDeProcesos } from '../../process-run/por-empresa/monitor-de-procesos.service';
import { ProcessRunService } from '../../process-run/process-run.service';
import { SupportSessionStatus } from '../../support/domain/support-session.enums';
import { SupportSession } from '../../support/entities/support-session.entity';
import { NavCountersService } from '../application/nav-counters.service';
import { PlatformProcessesService } from '../application/platform-processes.service';
import { SubscriptionStatus } from '../modules/entities/distributor-subscription.entity';
import {
  CompanyNavCountersController,
  PlatformNavCountersController,
} from './nav-counters.controller';

const A = 'empresa-a';
const B = 'empresa-b';
const BAJA = 'empresa-de-baja';
const DIA = 24 * 3600_000;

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
    req.distributorId = (req.headers['x-perfil'] as string) ?? null;
    return true;
  }
}

type Fila = Record<string, unknown>;

/** Evalúa el `where` de un `count` sobre filas en memoria. */
function cumple(fila: Fila, where: object): boolean {
  return Object.entries(where).every(([campo, esperado]) => {
    const valor = fila[campo];
    if (esperado instanceof FindOperator) {
      const limite: unknown = esperado.value;
      if (esperado.type === 'isNull') return valor === null;
      if (!(valor instanceof Date)) return false;
      if (esperado.type === 'moreThan') return valor > (limite as Date);
      if (esperado.type === 'between') {
        const [desde, hasta] = limite as [Date, Date];
        return valor >= desde && valor <= hasta;
      }
      throw new Error(`Operador no previsto: ${esperado.type}`);
    }
    if (esperado && typeof esperado === 'object') {
      return cumple(valor as Fila, esperado as object);
    }
    return valor === esperado;
  });
}

describe('Contadores del menú: /v3/platform/nav-counters y /v3/company/nav-counters', () => {
  let app: INestApplication<Server>;
  let sesiones: Fila[];
  let suscripciones: Fila[];
  let estados: Fila[];
  let pausas: Fila[];
  let permisos: string[];
  const count = jest.fn();
  const fallasDesde = jest.fn();

  const pendiente = (distributorId: string, venceEnMs = DIA): Fila => ({
    distributorId,
    status: SupportSessionStatus.PENDING,
    requestExpiresAt: new Date(Date.now() + venceEnMs),
  });
  const prueba = (
    dias: number,
    status = SubscriptionStatus.TRIAL,
    deletedAt: Date | null = null,
  ): Fila => ({
    status,
    trialEndsAt: new Date(Date.now() + dias * DIA),
    distributor: { deletedAt },
  });
  const estado = (
    proceso: ProcessName,
    salud: ProcessHealth,
    distributorId: string | null = null,
  ): Fila => ({
    proceso,
    salud,
    distributorId,
    ultima: null,
    ultimaBuena: null,
  });

  beforeAll(async () => {
    const dataSource = {
      getRepository: (entidad: unknown) => ({
        count: ({ where }: { where: object }) => {
          count(entidad, where);
          const filas = entidad === SupportSession ? sesiones : suscripciones;
          return Promise.resolve(filas.filter((f) => cumple(f, where)).length);
        },
      }),
    };
    const modulo = await Test.createTestingModule({
      controllers: [
        PlatformNavCountersController,
        CompanyNavCountersController,
      ],
      providers: [
        NavCountersService,
        PlatformProcessesService,
        { provide: getDataSourceToken(), useValue: dataSource },
        {
          provide: ProcessRunService,
          useValue: {
            estados: () => Promise.resolve(estados),
            fallasDesde,
          },
        },
        {
          provide: DistributorService,
          useValue: {
            findAll: () =>
              Promise.resolve([
                { distributorId: A, status: DistributorStatus.ACTIVE },
                { distributorId: B, status: DistributorStatus.ACTIVE },
              ]),
          },
        },
        { provide: MonitorDeProcesos, useValue: {} },
        {
          provide: PausasDeProcesos,
          useValue: { vigentes: () => Promise.resolve(pausas) },
        },
        {
          provide: StaffPermissionsService,
          useValue: {
            deUsuario: () =>
              Promise.resolve({ todos: false, rol: null, permisos }),
          },
        },
        { provide: APP_GUARD, useClass: AuthDePrueba },
        { provide: APP_GUARD, useClass: RolesGuard },
        { provide: APP_GUARD, useClass: PermissionGuard },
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
    sesiones = [];
    suscripciones = [];
    estados = [];
    pausas = [];
    permisos = ['soporte.ver'];
    count.mockClear();
  });

  const pedir = (ruta: string, rol: RoleType | null, perfil?: string) => {
    const r = request(app.getHttpServer()).get(`/api/v3/${ruta}`);
    if (rol) r.set('Authorization', 'Bearer x').set('x-rol', rol);
    if (perfil) r.set('x-perfil', perfil);
    return r;
  };

  describe('plataforma', () => {
    const ruta = 'platform/nav-counters';

    it('200: todo en cero sin pendientes', async () => {
      const r = await pedir(ruta, RoleType.SUPER_ADMIN).expect(200);
      expect(r.body).toEqual({
        failingProcesses: 0,
        supportSessionsPending: 0,
        trialsEndingSoon: 0,
      });
    });

    it('cuenta procesos (no alertas) con la salud del monitor, sin los pausados ni las empresas de baja', async () => {
      const [uno, dos, tres, cuatro, cinco] = Object.values(ProcessName);
      estados = [
        // El mismo proceso en dos empresas cuenta una vez.
        estado(uno, ProcessHealth.FAILED, A),
        estado(uno, ProcessHealth.LATE, B),
        estado(dos, ProcessHealth.STUCK),
        // Parcial, al día o sin corridas no son alerta.
        estado(tres, ProcessHealth.PARTIAL),
        estado(tres, ProcessHealth.OK, A),
        estado(tres, ProcessHealth.NEVER, B),
        // En pausa el proceso entero.
        estado(cuatro, ProcessHealth.FAILED),
        // Empresa que ya no está.
        estado(cinco, ProcessHealth.FAILED, BAJA),
      ];
      pausas = [
        { process: cuatro, distributorId: null },
        // La pausa de una sola empresa no calla el proceso.
        { process: dos, distributorId: A },
      ];
      const r = await pedir(ruta, RoleType.SUPER_ADMIN).expect(200);
      expect(r.body).toMatchObject({ failingProcesses: 2 });
      // La agrupada de fallas no hace falta para contar: no se consulta.
      expect(fallasDesde).not.toHaveBeenCalled();
    });

    it('cuenta los pedidos de soporte en plazo de todas las empresas', async () => {
      sesiones = [
        pendiente(A),
        pendiente(B),
        pendiente(A, -DIA),
        { ...pendiente(B), status: SupportSessionStatus.ACTIVE },
      ];
      const r = await pedir(ruta, RoleType.SUPER_ADMIN).expect(200);
      expect(r.body).toMatchObject({ supportSessionsPending: 2 });
    });

    it('cuenta las pruebas que vencen en 7 días o menos', async () => {
      suscripciones = [
        prueba(1),
        prueba(6.9),
        prueba(8),
        prueba(-1),
        prueba(2, SubscriptionStatus.ACTIVE),
        prueba(2, SubscriptionStatus.TRIAL, new Date()),
      ];
      const r = await pedir(ruta, RoleType.SUPER_ADMIN).expect(200);
      expect(r.body).toMatchObject({ trialsEndingSoon: 2 });
    });

    it('401 sin token; 403 admin de empresa, chofer y cliente', async () => {
      await pedir(ruta, null).expect(401);
      await pedir(ruta, RoleType.ADMIN, A).expect(403);
      await pedir(ruta, RoleType.DELIVERY, A).expect(403);
      await pedir(ruta, RoleType.CUSTOMER, A).expect(403);
      expect(count).not.toHaveBeenCalled();
    });
  });

  describe('empresa', () => {
    const ruta = 'company/nav-counters';

    it('200 y otra distribuidora: los pedidos de A no cuentan para B', async () => {
      sesiones = [pendiente(A), pendiente(A), pendiente(A, -DIA)];
      const deA = await pedir(ruta, RoleType.ADMIN, A).expect(200);
      expect(deA.body).toEqual({ supportRequestsToApprove: 2 });
      const deB = await pedir(ruta, RoleType.ADMIN, B).expect(200);
      expect(deB.body).toEqual({ supportRequestsToApprove: 0 });
    });

    it('400: sin distribuidora en la sesión', async () => {
      await pedir(ruta, RoleType.ADMIN).expect(400);
      expect(count).not.toHaveBeenCalled();
    });

    it('401 sin token; 403 super admin, chofer y cliente', async () => {
      await pedir(ruta, null).expect(401);
      await pedir(ruta, RoleType.SUPER_ADMIN, A).expect(403);
      await pedir(ruta, RoleType.DELIVERY, A).expect(403);
      await pedir(ruta, RoleType.CUSTOMER, A).expect(403);
      expect(count).not.toHaveBeenCalled();
    });

    it('403 PERMISSION_DENIED: admin sin `soporte.ver`', async () => {
      permisos = [];
      const r = await pedir(ruta, RoleType.ADMIN, A).expect(403);
      expect(r.body).toMatchObject({ code: 'PERMISSION_DENIED' });
      expect(count).not.toHaveBeenCalled();
    });
  });
});
