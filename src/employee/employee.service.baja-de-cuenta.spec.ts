import { ConflictException } from '@nestjs/common';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { DeliveryService } from '../delivery/delivery.service';
import { DocumentSequenceService } from '../document-sequence/document-sequence.service';
import { S3CleanupService } from '../s3/s3-cleanup.service';
import { UsersService } from '../users/users.service';
import { EmployeeRulesRegistry } from './employee-rules.registry';
import { EmployeeService, NOTA_BAJA_DE_USUARIO } from './employee.service';
import {
  Employee,
  EmployeeStatus,
  EmployeeTerminationReason,
} from './entities/employee.entity';
import { JobPositionService } from './job-position.service';

/**
 * La baja de una cuenta egresa y suelta el legajo; restaurarla lo devuelve
 * como estaba (`employee.user_removal` guarda el estado previo).
 */
describe('EmployeeService: baja y restauración de la cuenta del legajo', () => {
  let service: EmployeeService;
  let rules: { motivosQueImpidenElEgreso: jest.Mock };
  let save: jest.Mock;
  let legajo: Employee | null;

  const activo = (over: Partial<Employee> = {}): Employee =>
    ({
      employeeId: 'e1',
      userId: 'u1',
      status: EmployeeStatus.ACTIVE,
      hireDate: '2020-01-01',
      terminationDate: null,
      terminationReason: null,
      notes: 'Nota previa',
      userRemoval: null,
      ...over,
    }) as Employee;

  const manager = (): EntityManager =>
    ({
      getRepository: () => ({
        findOne: jest.fn(() => Promise.resolve(legajo)),
        createQueryBuilder: () => {
          const qb = {
            setLock: () => qb,
            where: () => qb,
            getOne: () => Promise.resolve(legajo),
          };
          return qb;
        },
        save,
      }),
    }) as unknown as EntityManager;

  beforeEach(() => {
    rules = { motivosQueImpidenElEgreso: jest.fn().mockResolvedValue([]) };
    save = jest.fn((e: unknown) => Promise.resolve(e));
    legajo = activo();
    service = new EmployeeService(
      {} as Repository<Employee>,
      {} as DataSource,
      {} as JobPositionService,
      {} as DocumentSequenceService,
      {} as DeliveryService,
      {} as UsersService,
      rules as unknown as EmployeeRulesRegistry,
      {} as S3CleanupService,
    );
  });

  describe('baja de la cuenta (egresarPorBajaDeUsuario)', () => {
    it('egresa el legajo activo, suelta la cuenta y guarda el estado de antes', async () => {
      await service.egresarPorBajaDeUsuario(manager(), 'u1');
      expect(legajo).toMatchObject({
        userId: null,
        status: EmployeeStatus.TERMINATED,
        terminationReason: EmployeeTerminationReason.OTHER,
        notes: `Nota previa\n${NOTA_BAJA_DE_USUARIO}`,
        userRemoval: {
          userId: 'u1',
          status: EmployeeStatus.ACTIVE,
          terminationDate: null,
          terminationReason: null,
          notes: 'Nota previa',
        },
      });
      expect(legajo?.terminationDate).toBeTruthy();
    });

    it('un legajo ya egresado sólo suelta la cuenta (y queda el estado de antes)', async () => {
      legajo = activo({
        status: EmployeeStatus.TERMINATED,
        terminationDate: '2026-01-01',
        terminationReason: EmployeeTerminationReason.RESIGNATION,
      });
      await service.egresarPorBajaDeUsuario(manager(), 'u1');
      expect(legajo).toMatchObject({
        userId: null,
        status: EmployeeStatus.TERMINATED,
        terminationDate: '2026-01-01',
        userRemoval: { status: EmployeeStatus.TERMINATED },
      });
    });

    it('con motivos que impiden el egreso: 409 y no escribe', async () => {
      rules.motivosQueImpidenElEgreso.mockResolvedValue([
        'tiene una rendición',
      ]);
      await expect(
        service.egresarPorBajaDeUsuario(manager(), 'u1'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(save).not.toHaveBeenCalled();
    });

    it('sin chequeos (deshacer una restauración) no pide las condiciones del egreso', async () => {
      rules.motivosQueImpidenElEgreso.mockResolvedValue([
        'tiene una rendición',
      ]);
      await service.egresarPorBajaDeUsuario(manager(), 'u1', {
        sinChequeos: true,
      });
      expect(rules.motivosQueImpidenElEgreso).not.toHaveBeenCalled();
      expect(legajo?.status).toBe(EmployeeStatus.TERMINATED);
    });

    it('sin legajo no hace nada', async () => {
      legajo = null;
      await service.egresarPorBajaDeUsuario(manager(), 'u1');
      expect(save).not.toHaveBeenCalled();
    });
  });

  describe('restauración de la cuenta (reponerPorRestauracionDeUsuario)', () => {
    /** El legajo tal como lo deja la baja de un legajo activo. */
    const tras_baja = (over: Partial<Employee> = {}): Employee =>
      activo({
        userId: null,
        status: EmployeeStatus.TERMINATED,
        terminationDate: '2026-11-20',
        terminationReason: EmployeeTerminationReason.OTHER,
        notes: `Nota previa\n${NOTA_BAJA_DE_USUARIO}`,
        userRemoval: {
          userId: 'u1',
          status: EmployeeStatus.ACTIVE,
          terminationDate: null,
          terminationReason: null,
          notes: 'Nota previa',
        },
        ...over,
      });

    it('vuelve activo, con sus notas y vinculado a la cuenta, y limpia el registro', async () => {
      legajo = tras_baja();
      await service.reponerPorRestauracionDeUsuario(manager(), 'u1');
      expect(legajo).toMatchObject({
        userId: 'u1',
        status: EmployeeStatus.ACTIVE,
        terminationDate: null,
        terminationReason: null,
        notes: 'Nota previa',
        userRemoval: null,
      });
    });

    it('un legajo que ya estaba egresado antes de la baja sigue egresado, ahora vinculado', async () => {
      legajo = tras_baja({
        notes: 'Nota previa',
        terminationReason: EmployeeTerminationReason.RESIGNATION,
        userRemoval: {
          userId: 'u1',
          status: EmployeeStatus.TERMINATED,
          terminationDate: '2026-11-20',
          terminationReason: EmployeeTerminationReason.RESIGNATION,
          notes: 'Nota previa',
        },
      });
      await service.reponerPorRestauracionDeUsuario(manager(), 'u1');
      expect(legajo).toMatchObject({
        userId: 'u1',
        status: EmployeeStatus.TERMINATED,
        terminationReason: EmployeeTerminationReason.RESIGNATION,
      });
    });

    it('si el legajo cambió después de la baja (lo reingresaron) sólo se lo vincula: no se le pisa el estado', async () => {
      legajo = tras_baja({
        status: EmployeeStatus.ACTIVE,
        terminationDate: null,
        terminationReason: null,
        notes: 'Reingresado',
      });
      await service.reponerPorRestauracionDeUsuario(manager(), 'u1');
      expect(legajo).toMatchObject({
        userId: 'u1',
        status: EmployeeStatus.ACTIVE,
        notes: 'Reingresado',
        userRemoval: null,
      });
    });

    it('si el legajo ya tiene otra cuenta, no se lo toca más que para limpiar el registro', async () => {
      legajo = tras_baja({ userId: 'otra-cuenta' });
      await service.reponerPorRestauracionDeUsuario(manager(), 'u1');
      expect(legajo).toMatchObject({
        userId: 'otra-cuenta',
        status: EmployeeStatus.TERMINATED,
        userRemoval: null,
      });
    });

    it('sin legajo de esa baja (o anterior a este registro) no hace nada', async () => {
      legajo = null;
      await service.reponerPorRestauracionDeUsuario(manager(), 'u1');
      expect(save).not.toHaveBeenCalled();
    });
  });
});
