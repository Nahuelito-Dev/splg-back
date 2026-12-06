import {
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager, IsNull, Repository } from 'typeorm';
import { auditContext } from '../audit/data/audit-context';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { UsersService } from './users.service';
import { User } from './entities/user.entity';
import { UserSession } from '../auth/sesion/entities/user-session.entity';
import { RoleType } from '../common/constants/role-type.enum';
import { FirebaseAuthPort } from '../firebase/ports/firebase-auth.port';
import { OrderLookupService } from '../order/lookup/order-lookup.service';
import { RedisService } from '../redis/redis.service';
import { TopesDelPlanService } from '../platform/access/topes-del-plan.service';
import { EVENTO_CHOFER_DADO_DE_BAJA } from '../delivery/events/chofer-dado-de-baja.event';

describe('UsersService', () => {
  let service: UsersService;
  let users: {
    exists: jest.Mock;
    findOne: jest.Mock;
    delete: jest.Mock;
    softRemove: jest.Mock;
    preload: jest.Mock;
  };
  let firebase: {
    deleteUserSafe: jest.Mock;
    updateUser: jest.Mock;
    revokeRefreshTokensSafe: jest.Mock;
  };
  let eventos: { emitAsync: jest.Mock; emit: jest.Mock };
  let orderLookup: {
    countActiveByDelivery: jest.Mock;
    countActiveByCustomer: jest.Mock;
  };
  let redis: { removeDriver: jest.Mock; get: jest.Mock };
  let manager: {
    softRemove: jest.Mock;
    query: jest.Mock;
    update: jest.Mock;
  };
  let dataSource: { transaction: jest.Mock; query: jest.Mock };
  let topes: { asegurarLugar: jest.Mock };

  beforeEach(() => {
    users = {
      exists: jest.fn().mockResolvedValue(false),
      findOne: jest.fn(),
      delete: jest.fn(),
      softRemove: jest.fn(),
      preload: jest.fn(),
    };
    firebase = {
      deleteUserSafe: jest.fn(),
      updateUser: jest.fn(),
      revokeRefreshTokensSafe: jest.fn().mockResolvedValue(undefined),
    };
    eventos = { emitAsync: jest.fn().mockResolvedValue([]), emit: jest.fn() };
    redis = {
      removeDriver: jest.fn().mockResolvedValue(undefined),
      get: jest.fn().mockResolvedValue(null),
    };
    orderLookup = {
      countActiveByDelivery: jest.fn().mockResolvedValue(0),
      countActiveByCustomer: jest.fn().mockResolvedValue(0),
    };
    manager = {
      softRemove: jest.fn(),
      query: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({ affected: 0 }),
    };
    dataSource = {
      transaction: jest.fn((fn: (m: unknown) => Promise<unknown>) =>
        fn(manager),
      ),
      query: jest.fn(),
    };
    topes = { asegurarLugar: jest.fn().mockResolvedValue(undefined) };
    service = new UsersService(
      users as unknown as Repository<User>,
      dataSource as unknown as DataSource,
      {} as ConfigService,
      firebase as unknown as FirebaseAuthPort,
      eventos as unknown as EventEmitter2,
      orderLookup as unknown as OrderLookupService,
      redis as unknown as RedisService,
      topes as unknown as TopesDelPlanService,
    );
  });

  describe('checkUserExists', () => {
    it('informa el correo y el teléfono por separado', async () => {
      // El correo está libre; el teléfono lo usa otra persona.
      users.exists.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      await expect(
        service.checkUserExists('libre@splg.com', '+5493764000000'),
      ).resolves.toEqual({ exists: true, email: false, phoneNumber: true });
    });

    it('cuenta también a los dados de baja, igual que el alta (assertDisponible)', async () => {
      await service.checkUserExists('baja@splg.com', '+5493764000001');
      for (const [consulta] of users.exists.mock.calls as [
        { withDeleted?: boolean },
      ][]) {
        expect(consulta.withDeleted).toBe(true);
      }
      expect(users.exists).toHaveBeenCalledTimes(2);
    });

    it('sin datos no consulta la base', async () => {
      await expect(service.checkUserExists()).resolves.toEqual({
        exists: false,
        email: false,
        phoneNumber: false,
      });
      expect(users.exists).not.toHaveBeenCalled();
    });
  });

  describe('findRemoved', () => {
    it('hace una consulta paginada y otra de total, con búsqueda escapada', async () => {
      const query = jest
        .fn()
        .mockResolvedValueOnce([
          {
            id: 'u-1',
            full_name: '50%_ off',
            email: 'baja@splg.com',
            phone_number: '+5493764000000',
            role: RoleType.DELIVERY,
            photo_key: null,
            removed_at: new Date('2026-11-20T10:00:00Z'),
            removed_by_id: 'u-admin',
            removed_by_full_name: 'Admin',
            employee_id: 'e-1',
            plan_has_capacity: false,
            restore_conflict: true,
          },
        ])
        .mockResolvedValueOnce([{ total: '1' }]);
      dataSource.query = query;
      const page = await service.findRemoved(
        { page: 2, limit: 20, search: '50%_ off' },
        'd-1',
      );
      expect(query).toHaveBeenCalledTimes(2);
      const [pageQuery, pageParams] = query.mock.calls[0] as [
        string,
        unknown[],
      ];
      expect(pageQuery).toContain("ILIKE $3 ESCAPE E'\\\\'");
      expect(pageParams).toEqual([
        'd-1',
        [RoleType.DELIVERY, RoleType.ADMIN],
        '%50\\%\\_ off%',
        20,
        20,
      ]);
      expect(page).toMatchObject({
        total: 1,
        page: 2,
        limit: 20,
        items: [
          {
            id: 'u-1',
            removedBy: { id: 'u-admin', fullName: 'Admin' },
            employeeId: 'e-1',
            planHasCapacity: false,
            canRestore: false,
            restoreBlockedReason: 'USER_RESTORE_CONFLICT',
          },
        ],
      });
    });
  });

  describe('remove', () => {
    it('da de baja lógica al usuario y a sus perfiles, sin borrar', async () => {
      const user = { userId: 'u1', firebaseUid: 'fb' };
      users.findOne.mockResolvedValue(user);
      await service.remove('u1');
      expect(users.findOne).toHaveBeenCalledWith({
        where: { userId: 'u1' },
        relations: ['customer', 'delivery', 'addresses', 'role', 'admins'],
      });
      expect(manager.softRemove).toHaveBeenCalledWith(user);
      expect(users.delete).not.toHaveBeenCalled();
    });

    it('cierra las sesiones abiertas con removed, después de la baja y en la misma transacción', async () => {
      users.findOne.mockResolvedValue({ userId: 'u1', firebaseUid: 'fb' });
      await service.remove('u1');
      expect(manager.update).toHaveBeenCalledWith(
        UserSession,
        { userId: 'u1', closedAt: expect.anything() as unknown },
        { closedAt: expect.any(Date) as unknown, closeReason: 'removed' },
      );
      expect(manager.softRemove.mock.invocationCallOrder[0]).toBeLessThan(
        manager.update.mock.invocationCallOrder[0],
      );
    });

    it('si la baja se rechaza (409) no se cierra ninguna sesión', async () => {
      users.findOne.mockResolvedValue({
        userId: 'u1',
        delivery: { deliveryId: 'dl1' },
      });
      orderLookup.countActiveByDelivery.mockResolvedValue(2);
      await expect(service.remove('u1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('con la baja hecha revoca las sesiones de Firebase', async () => {
      users.findOne.mockResolvedValue({ userId: 'u1', firebaseUid: 'fb' });
      await service.remove('u1');
      expect(firebase.revokeRefreshTokensSafe).toHaveBeenCalledWith(
        'fb',
        expect.anything(),
      );
    });

    it('sin cuenta de acceso no hay nada que revocar', async () => {
      users.findOne.mockResolvedValue({ userId: 'u1', firebaseUid: null });
      await service.remove('u1');
      expect(firebase.revokeRefreshTokensSafe).not.toHaveBeenCalled();
    });

    it('con la baja hecha corta sus conexiones de tiempo real', async () => {
      users.findOne.mockResolvedValue({ userId: 'u1', firebaseUid: 'fb' });
      await service.remove('u1');
      expect(eventos.emit).toHaveBeenCalledWith(
        'usuario.acceso-revocado',
        expect.objectContaining({ userId: 'u1', motivo: 'baja' }),
      );
    });

    describe('no dejar sin administrador', () => {
      const admin = (over: object = {}) => ({
        userId: 'u1',
        blocked: false,
        role: { type: RoleType.ADMIN },
        admins: [{ distributorId: 'd1' }],
        ...over,
      });
      /** `bloqueado`: lo que dice la base del destino, leído dentro del lock. */
      const base = (otros: number, bloqueado = false) =>
        manager.query.mockImplementation((sql: string) => {
          if (sql.includes('count(*)'))
            return Promise.resolve([{ n: String(otros) }]);
          if (sql.includes('SELECT blocked')) {
            return Promise.resolve([{ blocked: bloqueado }]);
          }
          return Promise.resolve([]);
        });

      it('el último admin activo de la distribuidora es 409, con lock por distribuidora', async () => {
        users.findOne.mockResolvedValue(admin());
        base(0);
        await expect(service.remove('u1')).rejects.toBeInstanceOf(
          ConflictException,
        );
        expect(manager.query).toHaveBeenCalledWith(
          expect.stringContaining('pg_advisory_xact_lock'),
          ['admin-baja:d1'],
        );
        expect(manager.softRemove).not.toHaveBeenCalled();
      });

      it('el último super admin activo es 409, con su propio lock', async () => {
        users.findOne.mockResolvedValue(
          admin({
            role: { type: RoleType.SUPER_ADMIN },
            admins: [{ distributorId: null }],
          }),
        );
        base(0);
        await expect(service.remove('u1')).rejects.toThrow(/super/);
        expect(manager.query).toHaveBeenCalledWith(
          expect.stringContaining('pg_advisory_xact_lock'),
          ['admin-baja:super'],
        );
      });

      it('con otro activo se da de baja', async () => {
        users.findOne.mockResolvedValue(admin());
        base(1);
        await service.remove('u1');
        expect(manager.softRemove).toHaveBeenCalled();
      });

      /** Hay otro admin activo, pero el destino es el único que gestiona roles. */
      const unicoGestor = () =>
        manager.query.mockImplementation((sql: string, params?: unknown[]) => {
          if (sql.includes('"is_system" OR')) {
            // Sin excluir a nadie: 1 (el destino). Excluyéndolo: 0.
            return Promise.resolve([{ n: params?.[3] ? 0 : 1 }]);
          }
          if (sql.includes('count(*)')) return Promise.resolve([{ n: '1' }]);
          if (sql.includes('SELECT blocked')) {
            return Promise.resolve([{ blocked: false }]);
          }
          return Promise.resolve([]);
        });

      it('el último que gestiona los roles (F37) es 409 LAST_ROLES_MANAGER, con el lock de roles después del de bajas', async () => {
        users.findOne.mockResolvedValue(admin());
        unicoGestor();
        const error = await service.remove('u1').catch((e: unknown) => e);
        expect(
          (error as ConflictException).getResponse() as Record<string, unknown>,
        ).toMatchObject({ statusCode: 409, code: 'LAST_ROLES_MANAGER' });
        expect(manager.softRemove).not.toHaveBeenCalled();
        const locks = (manager.query.mock.calls as [string, unknown[]][])
          .filter(([q]) => q.includes('pg_advisory_xact_lock'))
          .map(([, p]) => p[0]);
        expect(locks).toEqual(['admin-baja:d1', 'staff-role:d1']);
      });

      it('bloquear al último que gestiona los roles también es 409', async () => {
        users.findOne.mockResolvedValue(admin());
        unicoGestor();
        await expect(service.toggleBlockUser('u1', true)).rejects.toThrow(
          'gestionar los roles y permisos',
        );
      });

      it('si el destino ya está bloqueado en la base (leído tras el lock), no hay que contar a nadie', async () => {
        // la copia cargada antes de la transacción dice que no está bloqueado
        users.findOne.mockResolvedValue(admin({ blocked: false }));
        base(0, true);
        await service.remove('u1');
        expect(manager.softRemove).toHaveBeenCalled();
        const sqls = (manager.query.mock.calls as [string][]).map(([q]) => q);
        expect(sqls.some((q) => q.includes('count(*)'))).toBe(false);
        // y el lock se tomó ANTES de leer el estado
        expect(sqls[0]).toContain('pg_advisory_xact_lock');
        expect(sqls[1]).toContain('SELECT blocked');
      });
    });

    it('un chofer dado de baja sale del radar de Redis, por user_id y después del commit', async () => {
      const user = {
        userId: 'u1',
        firebaseUid: 'fb',
        delivery: { deliveryId: 'dl1' },
      };
      users.findOne.mockResolvedValue(user);
      let radarAntesDelCommit = false;
      dataSource.transaction.mockImplementation(
        async (fn: (m: unknown) => Promise<unknown>) => {
          await fn(manager);
          radarAntesDelCommit = redis.removeDriver.mock.calls.length > 0;
        },
      );
      await service.remove('u1');
      expect(radarAntesDelCommit).toBe(false);
      expect(redis.removeDriver).toHaveBeenCalledWith('u1');
    });

    it('si la baja falla (409) el chofer NO sale del radar', async () => {
      users.findOne.mockResolvedValue({
        userId: 'u1',
        delivery: { deliveryId: 'dl1' },
      });
      orderLookup.countActiveByDelivery.mockResolvedValue(1);
      await expect(service.remove('u1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(redis.removeDriver).not.toHaveBeenCalled();
    });

    it('si Redis falla la baja igual queda hecha', async () => {
      users.findOne.mockResolvedValue({
        userId: 'u1',
        delivery: { deliveryId: 'dl1' },
      });
      redis.removeDriver.mockRejectedValue(new Error('redis caído'));
      await expect(service.remove('u1')).resolves.toBeDefined();
    });

    it('un usuario que no es chofer no toca Redis', async () => {
      users.findOne.mockResolvedValue({ userId: 'u1' });
      await service.remove('u1');
      expect(redis.removeDriver).not.toHaveBeenCalled();
    });

    it('no carga `cars` para la baja: la flota es de la distribuidora, no se le lleva puesta al usuario', async () => {
      const user = { userId: 'u1', firebaseUid: 'fb' };
      users.findOne.mockResolvedValue(user);
      await service.remove('u1');
      const [{ relations }] = users.findOne.mock.calls[0] as [
        { relations: string[] },
      ];
      expect(relations).not.toContain('cars');
    });

    it('si tenía perfil de chofer, libera su vehículo en uso con el mismo evento que `DeliveryService.remove`', async () => {
      const user = {
        userId: 'u1',
        firebaseUid: 'fb',
        delivery: { deliveryId: 'dl1' },
      };
      users.findOne.mockResolvedValue(user);
      await service.remove('u1');
      // Con la transacción de la baja, para que liberar el vehículo vaya en ella.
      expect(eventos.emitAsync).toHaveBeenCalledWith(
        EVENTO_CHOFER_DADO_DE_BAJA,
        expect.objectContaining({ deliveryId: 'dl1', manager }),
      );
    });

    it('409 si el chofer tiene pedidos aceptados o en camino: no se da de baja nada', async () => {
      users.findOne.mockResolvedValue({
        userId: 'u1',
        firebaseUid: 'fb',
        delivery: { deliveryId: 'dl1' },
      });
      orderLookup.countActiveByDelivery.mockResolvedValue(2);
      await expect(service.remove('u1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(orderLookup.countActiveByDelivery).toHaveBeenCalledWith(
        'dl1',
        manager,
      );
      expect(manager.softRemove).not.toHaveBeenCalled();
      expect(eventos.emitAsync).not.toHaveBeenCalled();
      expect(firebase.updateUser).not.toHaveBeenCalled();
    });

    it('bloquea la fila del chofer ANTES de contar sus pedidos en curso', async () => {
      users.findOne.mockResolvedValue({
        userId: 'u1',
        delivery: { deliveryId: 'dl1' },
      });
      await service.remove('u1');
      const [consulta, parametros] = manager.query.mock.calls[0] as [
        string,
        string[][],
      ];
      expect(consulta).toContain('FOR NO KEY UPDATE');
      expect(parametros).toEqual([['dl1']]);
      expect(manager.query.mock.invocationCallOrder[0]).toBeLessThan(
        orderLookup.countActiveByDelivery.mock.invocationCallOrder[0],
      );
    });

    it('si liberar el vehículo falla, la baja se revierte y no se toca Firebase', async () => {
      users.findOne.mockResolvedValue({
        userId: 'u1',
        firebaseUid: 'fb',
        delivery: { deliveryId: 'dl1' },
      });
      eventos.emitAsync.mockRejectedValue(new Error('no se pudo liberar'));
      await expect(service.remove('u1')).rejects.toThrow('no se pudo liberar');
      expect(firebase.updateUser).not.toHaveBeenCalled();
    });

    it('sin perfil de chofer, no emite el evento de baja de chofer', async () => {
      const user = { userId: 'u1', firebaseUid: 'fb', delivery: null };
      users.findOne.mockResolvedValue(user);
      await service.remove('u1');
      expect(eventos.emitAsync).toHaveBeenCalledTimes(1);
      expect(eventos.emitAsync).toHaveBeenCalledWith(
        'usuario.dado-de-baja',
        expect.anything(),
      );
      expect(orderLookup.countActiveByDelivery).not.toHaveBeenCalled();
    });

    it('deshabilita la cuenta de Firebase en vez de borrarla', async () => {
      users.findOne.mockResolvedValue({ userId: 'u1', firebaseUid: 'fb' });
      await service.remove('u1');
      expect(firebase.updateUser).toHaveBeenCalledWith('fb', {
        disabled: true,
      });
      expect(firebase.deleteUserSafe).not.toHaveBeenCalled();
    });

    it('si Firebase falla, la baja igual queda hecha y se reintenta 3 veces', async () => {
      users.findOne.mockResolvedValue({ userId: 'u1', firebaseUid: 'fb' });
      firebase.updateUser.mockRejectedValue(new Error('caído'));
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      await expect(service.remove('u1')).resolves.toEqual({
        message: 'Usuario dado de baja',
      });
      expect(firebase.updateUser).toHaveBeenCalledTimes(3);
      // Queda registrado qué cuenta sigue habilitada.
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('sigue HABILITADA'),
      );
      error.mockRestore();
    });

    it('si Firebase falla una vez y después responde, la cuenta queda deshabilitada sin error', async () => {
      users.findOne.mockResolvedValue({ userId: 'u1', firebaseUid: 'fb' });
      firebase.updateUser
        .mockRejectedValueOnce(new Error('transitorio'))
        .mockResolvedValue(undefined);
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      await service.remove('u1');
      expect(firebase.updateUser).toHaveBeenCalledTimes(2);
      expect(error).not.toHaveBeenCalled();
      error.mockRestore();
    });

    it('un usuario inexistente es 404', async () => {
      users.findOne.mockResolvedValue(null);
      await expect(service.remove('u9')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  it('no cambia la contraseña de quien no tiene cuenta de acceso', async () => {
    users.preload.mockResolvedValue({ userId: 'u1', firebaseUid: null });
    await expect(
      service.update('u1', { password: 'Nueva1234' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(firebase.updateUser).not.toHaveBeenCalled();
  });

  describe('update: la contraseña se cambia al final de la transacción', () => {
    const conTransaccion = () => {
      const qr = {
        connect: jest.fn(),
        startTransaction: jest.fn(),
        commitTransaction: jest.fn(),
        rollbackTransaction: jest.fn(),
        release: jest.fn(),
        manager: {
          save: jest.fn(),
          findOne: jest.fn(),
          update: jest.fn().mockResolvedValue({ affected: 0 }),
        },
      };
      (
        dataSource as unknown as { createQueryRunner: () => unknown }
      ).createQueryRunner = () => qr;
      return qr;
    };

    it('con los controles pasados, la cambia antes del commit', async () => {
      users.preload.mockResolvedValue({ userId: 'u1', firebaseUid: 'fb1' });
      const qr = conTransaccion();
      await service.update('u1', { password: 'Nueva1234' });
      expect(firebase.updateUser).toHaveBeenCalledWith(
        'fb1',
        expect.objectContaining({ password: 'Nueva1234' }),
      );
      expect(qr.commitTransaction).toHaveBeenCalled();
    });

    it('cambiar la clave de otro revoca sus sesiones, después del commit', async () => {
      users.preload.mockResolvedValue({ userId: 'u1', firebaseUid: 'fb1' });
      const qr = conTransaccion();
      await service.update('u1', { password: 'Nueva1234' });
      expect(firebase.revokeRefreshTokensSafe).toHaveBeenCalledWith(
        'fb1',
        expect.anything(),
      );
      expect(qr.commitTransaction.mock.invocationCallOrder[0]).toBeLessThan(
        firebase.revokeRefreshTokensSafe.mock.invocationCallOrder[0],
      );
    });

    it('bloquear por PATCH revoca las sesiones', async () => {
      users.preload.mockResolvedValue({ userId: 'u1', firebaseUid: 'fb1' });
      const qr = conTransaccion();
      qr.manager.findOne.mockResolvedValue(null);
      await service.update('u1', { blocked: true });
      expect(firebase.revokeRefreshTokensSafe).toHaveBeenCalledWith(
        'fb1',
        expect.anything(),
      );
    });

    const cierre = (motivo: string) => [
      UserSession,
      { userId: 'u1', closedAt: expect.anything() as unknown },
      { closedAt: expect.any(Date) as unknown, closeReason: motivo },
    ];

    it('cambiar la clave de otro cierra sus sesiones con password_changed, en la misma transacción', async () => {
      users.preload.mockResolvedValue({ userId: 'u1', firebaseUid: 'fb1' });
      const qr = conTransaccion();
      await service.update('u1', { password: 'Nueva1234' });
      expect(qr.manager.update).toHaveBeenCalledWith(
        ...cierre('password_changed'),
      );
      expect(qr.manager.update.mock.invocationCallOrder[0]).toBeLessThan(
        qr.commitTransaction.mock.invocationCallOrder[0],
      );
    });

    it('bloquear por PATCH cierra sus sesiones con blocked', async () => {
      users.preload.mockResolvedValue({ userId: 'u1', firebaseUid: 'fb1' });
      const qr = conTransaccion();
      qr.manager.findOne.mockResolvedValue(null);
      await service.update('u1', { blocked: true });
      expect(qr.manager.update).toHaveBeenCalledWith(...cierre('blocked'));
    });

    it('si Firebase rechaza la clave se revierte todo: las sesiones siguen abiertas', async () => {
      users.preload.mockResolvedValue({ userId: 'u1', firebaseUid: 'fb1' });
      const qr = conTransaccion();
      firebase.updateUser.mockRejectedValue(new Error('firebase caído'));
      await expect(
        service.update('u1', { password: 'Nueva1234' }),
      ).rejects.toBeDefined();
      expect(qr.rollbackTransaction).toHaveBeenCalled();
      expect(qr.commitTransaction).not.toHaveBeenCalled();
    });

    it('si Firebase ya cambió la clave y el commit falla, las sesiones se cierran igual, fuera de la transacción revertida', async () => {
      users.preload.mockResolvedValue({ userId: 'u1', firebaseUid: 'fb1' });
      const qr = conTransaccion();
      qr.commitTransaction.mockRejectedValue(new Error('commit caído'));
      const fuera = {
        update: jest.fn().mockResolvedValue({ affected: 1 }),
      };
      dataSource.transaction.mockImplementation(
        (fn: (x: unknown) => Promise<unknown>) => fn(fuera),
      );
      await expect(
        service.update('u1', { password: 'Nueva1234' }),
      ).rejects.toBeDefined();
      expect(firebase.updateUser).toHaveBeenCalled();
      expect(qr.rollbackTransaction).toHaveBeenCalled();
      expect(fuera.update).toHaveBeenCalledWith(
        UserSession,
        { userId: 'u1', closedAt: expect.anything() as unknown },
        {
          closedAt: expect.any(Date) as unknown,
          closeReason: 'password_changed',
        },
      );
    });

    it('si falla antes de cambiar la clave en Firebase, no se cierra nada fuera de la transacción', async () => {
      users.preload.mockResolvedValue({ userId: 'u1', firebaseUid: 'fb1' });
      conTransaccion();
      const autorizar = jest.fn(() => Promise.reject(new ForbiddenException()));
      await expect(
        service.update('u1', { password: 'Nueva1234' }, autorizar),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('desbloquear o editar el nombre no cierra sesiones', async () => {
      users.preload.mockResolvedValue({ userId: 'u1', firebaseUid: 'fb1' });
      const qr = conTransaccion();
      await service.update('u1', { blocked: false, full_name: 'Ana' });
      expect(qr.manager.update).not.toHaveBeenCalled();
    });

    it('editar sólo el nombre no revoca', async () => {
      users.preload.mockResolvedValue({ userId: 'u1', firebaseUid: 'fb1' });
      conTransaccion();
      await service.update('u1', { full_name: 'Ana' });
      expect(firebase.revokeRefreshTokensSafe).not.toHaveBeenCalled();
    });

    it('si falla la transacción no se revoca', async () => {
      users.preload.mockResolvedValue({ userId: 'u1', firebaseUid: 'fb1' });
      conTransaccion();
      const autorizar = jest.fn(() => Promise.reject(new ForbiddenException()));
      await expect(
        service.update('u1', { password: 'Nueva1234' }, autorizar),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(firebase.revokeRefreshTokensSafe).not.toHaveBeenCalled();
    });

    it('si un control de la transacción falla, no queda cambiada', async () => {
      users.preload.mockResolvedValue({ userId: 'u1', firebaseUid: 'fb1' });
      const qr = conTransaccion();
      const autorizar = jest.fn(() => Promise.reject(new ForbiddenException()));
      await expect(
        service.update('u1', { password: 'Nueva1234' }, autorizar),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(firebase.updateUser).not.toHaveBeenCalled();
      expect(qr.rollbackTransaction).toHaveBeenCalled();
    });
  });

  describe('update: teléfono único', () => {
    it('un teléfono que ya tiene otro usuario (aunque esté dado de baja) es 409 y no guarda', async () => {
      users.findOne.mockResolvedValue({ userId: 'otro' });
      await expect(
        service.update('u1', { phone_number: '+5493764000001' }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(users.findOne).toHaveBeenCalledWith({
        where: { phoneNumber: '+5493764000001' },
        withDeleted: true,
      });
      expect(users.preload).not.toHaveBeenCalled();
    });

    it('el propio teléfono no choca consigo mismo', async () => {
      users.findOne.mockResolvedValue({ userId: 'u1' });
      users.preload.mockResolvedValue(undefined);
      await expect(
        service.update('u1', { phone_number: '+5493764000001' }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(users.preload).toHaveBeenCalled();
    });
  });

  describe('removeOwnAccount', () => {
    const cliente = (over: object = {}) => ({
      userId: 'u1',
      firebaseUid: 'fb1',
      customer: { customerId: 'c1' },
      ...over,
    });

    it('da de baja lógica la cuenta, deshabilita Firebase y avisa a los oyentes', async () => {
      const user = cliente();
      users.findOne
        .mockResolvedValueOnce({ userId: 'u1', firebaseUid: 'fb1' })
        .mockResolvedValueOnce(user);
      await expect(service.removeOwnAccount('u1')).resolves.toEqual({
        message: 'Tu cuenta fue dada de baja',
      });
      expect(orderLookup.countActiveByCustomer).toHaveBeenCalledWith(
        'u1',
        manager,
      );
      expect(manager.softRemove).toHaveBeenCalledWith(user);
      expect(users.delete).not.toHaveBeenCalled();
      expect(firebase.updateUser).toHaveBeenCalledWith('fb1', {
        disabled: true,
      });
      expect(eventos.emitAsync).toHaveBeenCalledWith(
        'usuario.dado-de-baja',
        expect.objectContaining({ userId: 'u1' }),
      );
    });

    it('con pedidos en curso es 409 y no toca nada', async () => {
      users.findOne
        .mockResolvedValueOnce({ userId: 'u1', firebaseUid: 'fb1' })
        .mockResolvedValueOnce(cliente());
      orderLookup.countActiveByCustomer.mockResolvedValue(2);
      const error: unknown = await service
        .removeOwnAccount('u1')
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).message).toMatch(
        /2 pedido\(s\) en curso/,
      );
      expect(manager.softRemove).not.toHaveBeenCalled();
      expect(firebase.updateUser).not.toHaveBeenCalled();
    });

    it('cuenta los pedidos del usuario autenticado, de cualquier distribuidora', async () => {
      users.findOne
        .mockResolvedValueOnce({ userId: 'u1' })
        .mockResolvedValueOnce(cliente({ firebaseUid: null }));
      await service.removeOwnAccount('u1');
      // Sin filtro de tenant: lo del otro tenant también bloquea la baja.
      expect(orderLookup.countActiveByCustomer.mock.calls[0]).toEqual([
        'u1',
        manager,
      ]);
      expect(firebase.updateUser).not.toHaveBeenCalled();
    });

    it('repetida sobre una cuenta ya dada de baja es inocua: no vuelve a darla de baja', async () => {
      users.findOne.mockResolvedValueOnce({
        userId: 'u1',
        firebaseUid: 'fb1',
        deletedAt: new Date(),
      });
      await expect(service.removeOwnAccount('u1')).resolves.toEqual({
        message: 'Tu cuenta ya estaba dada de baja',
      });
      expect(manager.softRemove).not.toHaveBeenCalled();
      expect(eventos.emitAsync).not.toHaveBeenCalled();
      expect(firebase.updateUser).toHaveBeenCalledWith('fb1', {
        disabled: true,
      });
    });

    it('un usuario inexistente es 404', async () => {
      users.findOne.mockResolvedValueOnce(null);
      await expect(service.removeOwnAccount('nadie')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('bloquea la cuenta (FOR NO KEY UPDATE) antes de contar los pedidos', async () => {
      users.findOne
        .mockResolvedValueOnce({ userId: 'u1' })
        .mockResolvedValueOnce(cliente());
      manager.query.mockResolvedValueOnce([{ deleted: false }]);
      await service.removeOwnAccount('u1');
      const [sql, params] = manager.query.mock.calls[0] as [string, string[]];
      expect(sql).toContain('FROM "user"');
      expect(sql).toContain('FOR NO KEY UPDATE');
      expect(params).toEqual(['u1']);
      expect(manager.query.mock.invocationCallOrder[0]).toBeLessThan(
        orderLookup.countActiveByCustomer.mock.invocationCallOrder[0],
      );
    });

    it('doble baja concurrente: la que llega después de la otra no repite la baja', async () => {
      users.findOne
        .mockResolvedValueOnce({ userId: 'u1', firebaseUid: 'fb1' })
        .mockResolvedValueOnce(cliente());
      manager.query.mockResolvedValueOnce([{ deleted: true }]);
      await expect(service.removeOwnAccount('u1')).resolves.toEqual({
        message: 'Tu cuenta fue dada de baja',
      });
      expect(orderLookup.countActiveByCustomer).not.toHaveBeenCalled();
      expect(manager.softRemove).not.toHaveBeenCalled();
      expect(eventos.emitAsync).not.toHaveBeenCalled();
    });

    it('la baja que hace un admin (remove) no mira los pedidos del cliente', async () => {
      users.findOne.mockResolvedValue(cliente());
      orderLookup.countActiveByCustomer.mockResolvedValue(5);
      await service.remove('u1');
      expect(manager.softRemove).toHaveBeenCalled();
    });
  });

  describe('findAll', () => {
    const armarQb = () => {
      const qb = {
        leftJoinAndSelect: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
      };
      (
        users as unknown as { createQueryBuilder: jest.Mock }
      ).createQueryBuilder = jest.fn().mockReturnValue(qb);
      return qb;
    };

    it('orden estable: la fecha de alta y, con la misma fecha, el id', async () => {
      const qb = armarQb();
      await service.findAll({});
      expect(qb.orderBy).toHaveBeenCalledWith('user.createdAt', 'DESC');
      expect(qb.addOrderBy).toHaveBeenCalledWith('user.userId', 'ASC');
    });

    it('sin role ni distribuidora (plataforma) lista sólo las cuentas del panel', async () => {
      const qb = armarQb();
      await service.findAll({});
      expect(qb.andWhere).toHaveBeenCalledTimes(1);
      expect(qb.andWhere).toHaveBeenCalledWith(
        'role.type IN (:...cuentasDePlataforma)',
        { cuentasDePlataforma: [RoleType.SUPER_ADMIN, RoleType.ADMIN] },
      );
    });

    it('con distribuidora no se limita a las cuentas del panel', async () => {
      const qb = armarQb();
      await service.findAll({}, 'd1');
      expect(qb.andWhere).not.toHaveBeenCalledWith(
        'role.type IN (:...cuentasDePlataforma)',
        expect.anything(),
      );
    });

    it('filtra por el tipo de rol y acota por distribuidora', async () => {
      const qb = armarQb();
      await service.findAll({ role: RoleType.DELIVERY }, 'd1');
      expect(qb.andWhere).toHaveBeenCalledWith('role.type = :role', {
        role: 'delivery',
      });
      expect(qb.andWhere).toHaveBeenCalledWith(
        expect.stringContaining('pert_d.distributor_id = :distributorId'),
        { distributorId: 'd1' },
      );
    });
  });

  describe('toggleBlockUser', () => {
    const admin = {
      userId: 'u1',
      email: 'a@splg.com',
      blocked: false,
      role: { type: RoleType.ADMIN },
      admins: [{ distributorId: 'd1' }],
    };
    const conManager = (otros: number) => {
      const m = {
        query: jest.fn((sql: string) =>
          Promise.resolve(
            sql.includes('count(*)')
              ? [{ n: String(otros) }]
              : sql.includes('SELECT blocked')
                ? [{ blocked: false }]
                : [],
          ),
        ),
        findOneByOrFail: jest
          .fn()
          .mockResolvedValue({ userId: 'u1', blocked: false }),
        save: jest.fn(),
        update: jest.fn().mockResolvedValue({ affected: 0 }),
      };
      dataSource.transaction.mockImplementation(
        (fn: (x: unknown) => Promise<unknown>) => fn(m),
      );
      return m;
    };

    it('bloquear al último admin activo es 409 y no guarda nada', async () => {
      users.findOne.mockResolvedValue(admin);
      const m = conManager(0);
      await expect(service.toggleBlockUser('u1', true)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(m.save).not.toHaveBeenCalled();
      expect(eventos.emit).not.toHaveBeenCalled();
    });

    it('bloquear cierra sus sesiones con blocked en la transacción; desbloquear no', async () => {
      users.findOne.mockResolvedValue(admin);
      const m = conManager(1);
      await service.toggleBlockUser('u1', true);
      expect(m.update).toHaveBeenCalledWith(
        UserSession,
        { userId: 'u1', closedAt: expect.anything() as unknown },
        { closedAt: expect.any(Date) as unknown, closeReason: 'blocked' },
      );
      m.update.mockClear();
      await service.toggleBlockUser('u1', false);
      expect(m.update).not.toHaveBeenCalled();
    });

    it('bloquear corta sus conexiones; desbloquear no', async () => {
      users.findOne.mockResolvedValue(admin);
      conManager(1);
      await service.toggleBlockUser('u1', true);
      expect(eventos.emit).toHaveBeenCalledWith(
        'usuario.acceso-revocado',
        expect.objectContaining({ userId: 'u1', motivo: 'bloqueo' }),
      );
      eventos.emit.mockClear();
      await service.toggleBlockUser('u1', false);
      expect(eventos.emit).not.toHaveBeenCalled();
    });

    it('bloquear revoca las sesiones de Firebase; desbloquear no', async () => {
      users.findOne.mockResolvedValue({ ...admin, firebaseUid: 'fb1' });
      conManager(1);
      await service.toggleBlockUser('u1', true);
      expect(firebase.revokeRefreshTokensSafe).toHaveBeenCalledWith(
        'fb1',
        expect.anything(),
      );
      firebase.revokeRefreshTokensSafe.mockClear();
      await service.toggleBlockUser('u1', false);
      expect(firebase.revokeRefreshTokensSafe).not.toHaveBeenCalled();
    });

    it('el bloqueo que no se concreta (último admin) no revoca nada', async () => {
      users.findOne.mockResolvedValue({ ...admin, firebaseUid: 'fb1' });
      conManager(0);
      await expect(service.toggleBlockUser('u1', true)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(firebase.revokeRefreshTokensSafe).not.toHaveBeenCalled();
    });

    it('con otro activo bloquea, y desbloquear no pasa por la regla', async () => {
      users.findOne.mockResolvedValue(admin);
      const m = conManager(1);
      await service.toggleBlockUser('u1', true);
      expect(m.save).toHaveBeenCalledWith(
        expect.objectContaining({ blocked: true }),
      );
      m.query.mockClear();
      await service.toggleBlockUser('u1', false);
      expect(m.query).not.toHaveBeenCalled();
    });
  });

  describe('la regla sobre la cuenta de otro corre dentro de la transacción que escribe', () => {
    const admin = {
      userId: 'u1',
      email: 'a@splg.com',
      blocked: false,
      firebaseUid: 'fb',
      role: { type: RoleType.ADMIN },
      admins: [{ distributorId: 'd1' }],
    };
    const rechaza = () =>
      jest.fn((m: unknown) => {
        orden.push(m === manager ? 'regla-en-tx' : 'regla-fuera');
        return Promise.reject(new ForbiddenException());
      });
    let orden: string[];

    beforeEach(() => {
      orden = [];
      manager.query.mockImplementation((sql: string) => {
        orden.push(sql.includes('pg_advisory') ? 'lock' : 'consulta');
        return Promise.resolve(
          sql.includes('count(*)')
            ? [{ n: '1' }]
            : sql.includes('SELECT blocked')
              ? [{ blocked: false }]
              : [],
        );
      });
      users.findOne.mockResolvedValue(admin);
    });

    it('baja: primero la regla, con el manager de la transacción; si dice que no, no da de baja', async () => {
      const autorizar = rechaza();
      await expect(service.remove('u1', { autorizar })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(orden[0]).toBe('regla-en-tx');
      expect(manager.softRemove).not.toHaveBeenCalled();
      expect(firebase.deleteUserSafe).not.toHaveBeenCalled();
    });

    it('bloqueo: primero la regla; si dice que no, no guarda ni corta conexiones', async () => {
      const m = {
        query: manager.query,
        findOneByOrFail: jest.fn().mockResolvedValue({ userId: 'u1' }),
        save: jest.fn(),
      };
      dataSource.transaction.mockImplementation(
        (fn: (x: unknown) => Promise<unknown>) => fn(m),
      );
      const autorizar = jest.fn(() => Promise.reject(new ForbiddenException()));
      await expect(
        service.toggleBlockUser('u1', true, autorizar),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(autorizar).toHaveBeenCalledWith(m);
      expect(m.save).not.toHaveBeenCalled();
      expect(eventos.emit).not.toHaveBeenCalled();
    });

    it('edición: la regla corre en la transacción y, si dice que no, no guarda', async () => {
      users.preload.mockResolvedValue({ ...admin, fullName: 'Otro' });
      const qr = {
        connect: jest.fn(),
        startTransaction: jest.fn(),
        commitTransaction: jest.fn(),
        rollbackTransaction: jest.fn(),
        release: jest.fn(),
        manager: {
          save: jest.fn(),
          findOne: jest.fn(),
          update: jest.fn().mockResolvedValue({ affected: 0 }),
        },
      };
      (
        dataSource as unknown as { createQueryRunner: () => unknown }
      ).createQueryRunner = () => qr;
      const autorizar = jest.fn(() => Promise.reject(new ForbiddenException()));
      await expect(
        service.update('u1', { full_name: 'Otro' }, autorizar),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(autorizar).toHaveBeenCalledWith(qr.manager);
      expect(qr.manager.save).not.toHaveBeenCalled();
      expect(qr.rollbackTransaction).toHaveBeenCalled();
      expect(qr.commitTransaction).not.toHaveBeenCalled();
    });
  });

  describe('revocarSesionesDe', () => {
    it('revoca por el uid del usuario', async () => {
      users.findOne.mockResolvedValue({ userId: 'u1', firebaseUid: 'fb1' });
      await service.revocarSesionesDe('u1');
      expect(firebase.revokeRefreshTokensSafe).toHaveBeenCalledWith(
        'fb1',
        expect.anything(),
      );
    });

    it('sin cuenta de acceso o inexistente no hace nada', async () => {
      users.findOne.mockResolvedValueOnce({ userId: 'u1', firebaseUid: null });
      await service.revocarSesionesDe('u1');
      users.findOne.mockResolvedValueOnce(null);
      await service.revocarSesionesDe('u2');
      expect(firebase.revokeRefreshTokensSafe).not.toHaveBeenCalled();
    });
  });

  describe('bloquearEnTransaccion (egreso de un empleado)', () => {
    const conAdmin = (otros: number) => {
      const m = {
        findOne: jest.fn().mockResolvedValue({
          userId: 'u1',
          blocked: false,
          role: { type: RoleType.ADMIN },
          admins: [{ distributorId: 'd1' }],
        }),
        query: jest.fn((sql: string) =>
          Promise.resolve(
            sql.includes('count(*)')
              ? [{ n: String(otros) }]
              : sql.includes('SELECT blocked')
                ? [{ blocked: false }]
                : [],
          ),
        ),
        update: jest.fn().mockResolvedValue({ affected: 1 }),
      };
      return m;
    };

    it('el último administrador activo de la empresa no se bloquea por el egreso (409)', async () => {
      const m = conAdmin(0);
      await expect(
        service.bloquearEnTransaccion(m as unknown as EntityManager, 'u1'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(m.update).not.toHaveBeenCalled();
    });

    it('cierra las sesiones abiertas con blocked, en la misma transacción', async () => {
      const m = conAdmin(1);
      await service.bloquearEnTransaccion(m as unknown as EntityManager, 'u1');
      expect(m.update).toHaveBeenCalledWith(
        UserSession,
        { userId: 'u1', closedAt: expect.anything() as unknown },
        { closedAt: expect.any(Date) as unknown, closeReason: 'blocked' },
      );
    });

    it('si la cuenta no existe (404) no cierra nada', async () => {
      const m = conAdmin(1);
      m.update.mockResolvedValueOnce({ affected: 0 });
      await expect(
        service.bloquearEnTransaccion(m as unknown as EntityManager, 'u1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(m.update).toHaveBeenCalledTimes(1);
    });

    it('con otro administrador activo, bloquea', async () => {
      const m = conAdmin(1);
      await service.bloquearEnTransaccion(m as unknown as EntityManager, 'u1');
      expect(m.update).toHaveBeenCalledWith(
        User,
        { userId: 'u1' },
        { blocked: true },
      );
    });
  });
  describe('identidad de la sesión', () => {
    let actualizar: jest.Mock;

    beforeEach(() => {
      actualizar = jest.fn().mockResolvedValue({ affected: 1 });
      Object.assign(manager, { update: actualizar });
      Object.assign(users, { update: jest.fn() });
    });

    it('findParaSesion por uid: filtra por firebaseUid con las relaciones del perfil completo', async () => {
      users.findOne.mockResolvedValue({ userId: 'u-1' });

      await service.findParaSesion({ firebaseUid: 'uid-1' }, 'completo');

      expect(users.findOne).toHaveBeenCalledWith({
        where: { firebaseUid: 'uid-1' },
        relations: [
          'role',
          'customer',
          'customer.declaredCylinderType',
          'delivery',
          'cars',
          'addresses',
          'admins',
        ],
      });
    });

    it('findParaSesion por correo, perfil liviano: sólo rol, admins y delivery', async () => {
      users.findOne.mockResolvedValue(null);

      await expect(
        service.findParaSesion({ email: 'Ana@SPLG.com' }, 'liviano'),
      ).resolves.toBeNull();

      const [consulta] = users.findOne.mock.calls[0] as [
        { where: Record<string, unknown>; relations: string[] },
      ];
      expect(Object.keys(consulta.where)).toEqual(['email']);
      expect(consulta.relations).toEqual(['role', 'admins', 'delivery']);
    });

    it('vincularFirebaseUid: sólo actualiza la fila que todavía no tiene uid', async () => {
      await expect(service.vincularFirebaseUid('u-1', 'uid-1')).resolves.toBe(
        true,
      );

      const [, donde, cambios] = actualizar.mock.calls[0] as [
        unknown,
        { userId: string; firebaseUid: unknown },
        unknown,
      ];
      expect(donde.userId).toBe('u-1');
      // La condición `firebase_uid IS NULL` viaja en el mismo UPDATE.
      expect(donde.firebaseUid).toEqual(IsNull());
      expect(cambios).toEqual({ firebaseUid: 'uid-1' });
    });

    it('vincularFirebaseUid: si la fila ya tenía uid no cambia nada y devuelve false', async () => {
      actualizar.mockResolvedValue({ affected: 0 });

      await expect(service.vincularFirebaseUid('u-1', 'uid-2')).resolves.toBe(
        false,
      );
    });

    it('vincularFirebaseUid: un uid que ya es de otra cuenta (único violado) devuelve false', async () => {
      actualizar.mockRejectedValue(
        Object.assign(new Error('duplicate key'), {
          driverError: { code: '23505' },
        }),
      );

      await expect(service.vincularFirebaseUid('u-1', 'uid-1')).resolves.toBe(
        false,
      );
    });

    it('vincularFirebaseUid: otra falla de la base se propaga', async () => {
      actualizar.mockRejectedValue(new Error('connection terminated'));

      await expect(service.vincularFirebaseUid('u-1', 'uid-1')).rejects.toThrow(
        'connection terminated',
      );
    });

    it('vincularFirebaseUid: toma el lock del uid antes de escribirlo', async () => {
      await service.vincularFirebaseUid('u-1', 'uid-1');

      expect(manager.query).toHaveBeenCalledWith(
        `SELECT pg_advisory_xact_lock(hashtext('firebase_uid:' || $1))`,
        ['uid-1'],
      );
      expect(manager.query.mock.invocationCallOrder[0]).toBeLessThan(
        actualizar.mock.invocationCallOrder[0],
      );
      expect(redis.get).toHaveBeenCalledWith('firebase:uid-borrado:uid-1');
    });

    it('vincularFirebaseUid: si la limpieza borró la cuenta, no vincula y devuelve false', async () => {
      redis.get.mockResolvedValue('alta-1');

      await expect(service.vincularFirebaseUid('u-1', 'uid-1')).resolves.toBe(
        false,
      );
      expect(actualizar).not.toHaveBeenCalled();
    });

    it('crearEnTransaccion: con el lock del uid; si la cuenta se borró, 409 y no crea la fila', async () => {
      const repo = {
        create: jest.fn((d: object) => d),
        save: jest.fn((d: object) => Promise.resolve({ ...d, userId: 'u-9' })),
      };
      const tx = {
        query: jest.fn().mockResolvedValue([]),
        getRepository: jest.fn(() => repo),
      };
      const datos = {
        email: 'ana@gas.com',
        fullName: 'Ana',
        firebaseUid: 'uid-9',
        roleId: 'r-1',
      };

      await expect(
        service.crearEnTransaccion(tx as unknown as EntityManager, datos),
      ).resolves.toMatchObject({ userId: 'u-9', firebaseUid: 'uid-9' });
      expect(tx.query).toHaveBeenCalledWith(
        `SELECT pg_advisory_xact_lock(hashtext('firebase_uid:' || $1))`,
        ['uid-9'],
      );
      expect(tx.query.mock.invocationCallOrder[0]).toBeLessThan(
        repo.save.mock.invocationCallOrder[0],
      );

      repo.save.mockClear();
      redis.get.mockResolvedValue('alta-1');
      await expect(
        service.crearEnTransaccion(tx as unknown as EntityManager, datos),
      ).rejects.toMatchObject({
        response: { code: 'FIREBASE_ACCOUNT_DELETED' },
        status: 409,
      });
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('Redis caído: vincularFirebaseUid y crearEnTransaccion responden 503 FIREBASE_LINK_UNAVAILABLE sin escribir', async () => {
      redis.get.mockRejectedValue(new Error('ECONNREFUSED'));

      await expect(
        service.vincularFirebaseUid('u-1', 'uid-1'),
      ).rejects.toMatchObject({
        status: 503,
        response: { code: 'FIREBASE_LINK_UNAVAILABLE' },
      });
      expect(actualizar).not.toHaveBeenCalled();

      const repo = { create: jest.fn((d: object) => d), save: jest.fn() };
      const tx = {
        query: jest.fn().mockResolvedValue([]),
        getRepository: jest.fn(() => repo),
      };
      await expect(
        service.crearEnTransaccion(tx as unknown as EntityManager, {
          email: 'ana@gas.com',
          fullName: 'Ana',
          firebaseUid: 'uid-9',
          roleId: 'r-1',
        }),
      ).rejects.toMatchObject({
        status: 503,
        response: { code: 'FIREBASE_LINK_UNAVAILABLE' },
      });
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('vincularFirebaseUid: el cambio queda a nombre del propio usuario', async () => {
      let actor: string | null | undefined;
      actualizar.mockImplementation(() => {
        actor = auditContext.getStore()?.userId;
        return Promise.resolve({ affected: 1 });
      });

      await service.vincularFirebaseUid('u-1', 'uid-1');

      expect(actor).toBe('u-1');
    });

    it('marcarEmailVerificado: sólo toca la fila que no estaba verificada', async () => {
      const update = (users as unknown as { update: jest.Mock }).update;

      await service.marcarEmailVerificado('u-1');

      expect(update).toHaveBeenCalledWith(
        { userId: 'u-1', emailVerified: false },
        { emailVerified: true },
      );
    });
  });

  describe('restore (deshacer una baja)', () => {
    const D = 'dist-1';
    const baja = new Date('2026-11-20T10:00:00Z');
    let restaurados: string[];
    let consultas: string[];

    const dadoDeBaja = (over: Record<string, unknown> = {}) => ({
      userId: 'u-1',
      email: 'chofer@correo.com',
      phoneNumber: '+5493764000000',
      firebaseUid: 'uid-1',
      deletedAt: baja,
      role: { type: RoleType.DELIVERY },
      delivery: { deliveryId: 'dl-1', distributorId: D },
      admins: [],
      ...over,
    });

    beforeEach(() => {
      restaurados = [];
      consultas = [];
      manager = {
        softRemove: jest.fn(),
        query: jest.fn((sql: string) => {
          consultas.push(sql);
          if (sql.includes('IS NOT NULL AS deleted')) {
            return Promise.resolve([{ deleted: true }]);
          }
          return Promise.resolve([]);
        }),
        restore: jest.fn((_e: unknown, id: string) => {
          restaurados.push(`user:${id}`);
          return Promise.resolve();
        }),
        createQueryBuilder: jest.fn(() => ({
          restore: () => ({
            from: (entidad: { name: string }) => ({
              where: (condicion: string) => {
                restaurados.push(`${entidad.name}:${condicion}`);
                return { execute: () => Promise.resolve() };
              },
            }),
          }),
        })),
      } as unknown as typeof manager;
      users.findOne.mockResolvedValue(dadoDeBaja());
      firebase.updateUser.mockResolvedValue({});
    });

    it('restaura al usuario y a los perfiles de la MISMA baja, y habilita Firebase', async () => {
      await service.restore('u-1');

      expect(restaurados).toEqual([
        expect.stringMatching(
          /^Delivery:.*"deletedAt" = \(SELECT "deletedAt" FROM "user"/,
        ) as string,
        expect.stringMatching(/^Customer:/) as string,
        expect.stringMatching(/^UserAddress:/) as string,
        'user:u-1',
      ]);
      expect(firebase.updateUser).toHaveBeenCalledWith('uid-1', {
        disabled: false,
      });
    });

    it('lee la cuenta con sus bajas (withDeleted) y vuelve a mirar con lock dentro de la transacción', async () => {
      await service.restore('u-1');
      expect(users.findOne).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ withDeleted: true }),
      );
      expect(consultas.some((q) => q.includes('FOR UPDATE'))).toBe(true);
    });

    it('un chofer cuenta para el tope de su empresa, con el manager de la transacción', async () => {
      await service.restore('u-1');
      expect(topes.asegurarLugar).toHaveBeenCalledWith(
        manager,
        D,
        RoleType.DELIVERY,
      );
    });

    it('un admin cuenta para el tope de administradores de su empresa', async () => {
      users.findOne.mockResolvedValue(
        dadoDeBaja({
          role: { type: RoleType.ADMIN },
          delivery: null,
          admins: [{ distributorId: D }],
        }),
      );
      await service.restore('u-1');
      expect(topes.asegurarLugar).toHaveBeenCalledWith(
        manager,
        D,
        RoleType.ADMIN,
      );
    });

    it('un cliente no cuenta para ningún tope', async () => {
      users.findOne.mockResolvedValue(
        dadoDeBaja({ role: { type: RoleType.CUSTOMER }, delivery: null }),
      );
      await service.restore('u-1');
      expect(topes.asegurarLugar).not.toHaveBeenCalled();
    });

    it('con el tope alcanzado: 409 PLAN_LIMIT_REACHED y no cambia nada (ni Firebase)', async () => {
      topes.asegurarLugar.mockRejectedValue(
        Object.assign(new ConflictException('tope'), {
          response: { code: 'PLAN_LIMIT_REACHED' },
        }),
      );
      await expect(service.restore('u-1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(restaurados).toEqual([]);
      expect(firebase.updateUser).not.toHaveBeenCalled();
    });

    it('no existe: 404', async () => {
      users.findOne.mockResolvedValue(null);
      await expect(service.restore('u-x')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('no está dado de baja: 409 USER_NOT_DELETED', async () => {
      users.findOne.mockResolvedValue(dadoDeBaja({ deletedAt: null }));
      await expect(service.restore('u-1')).rejects.toMatchObject({
        status: 409,
        response: { code: 'USER_NOT_DELETED' },
      });
      expect(restaurados).toEqual([]);
    });

    it('si otra restauración ganó la carrera (ya no está de baja al bloquearlo): 409 USER_NOT_DELETED', async () => {
      manager.query.mockImplementation((sql: string) =>
        Promise.resolve(
          sql.includes('IS NOT NULL AS deleted') ? [{ deleted: false }] : [],
        ),
      );
      await expect(service.restore('u-1')).rejects.toMatchObject({
        response: { code: 'USER_NOT_DELETED' },
      });
      expect(restaurados).toEqual([]);
    });

    it('su correo o teléfono ya lo usa otra cuenta activa: 409 USER_RESTORE_CONFLICT y no cambia nada', async () => {
      manager.query.mockImplementation((sql: string) => {
        if (sql.includes('IS NOT NULL AS deleted')) {
          return Promise.resolve([{ deleted: true }]);
        }
        return Promise.resolve(
          sql.includes('lower(otra.email)') ? [{ '?column?': 1 }] : [],
        );
      });
      await expect(service.restore('u-1')).rejects.toMatchObject({
        status: 409,
        response: { code: 'USER_RESTORE_CONFLICT' },
      });
      expect(restaurados).toEqual([]);
      expect(firebase.updateUser).not.toHaveBeenCalled();
    });

    it('Firebase con auth/user-not-found: 409 AUTH_ACCOUNT_MISSING (reintentar no lo arregla), y también se deshace', async () => {
      firebase.updateUser.mockRejectedValue(
        Object.assign(new Error('no user'), { code: 'auth/user-not-found' }),
      );
      (manager as unknown as { getRepository: unknown }).getRepository =
        jest.fn(() => ({ findOne: jest.fn().mockResolvedValue(dadoDeBaja()) }));
      await expect(service.restore('u-1')).rejects.toMatchObject({
        status: 409,
        response: { code: 'AUTH_ACCOUNT_MISSING' },
      });
      expect(dataSource.transaction).toHaveBeenCalledTimes(2);
    });

    it('el 503 no dice que «no se restauró nada» y avisa que la cuenta sigue dada de baja', async () => {
      firebase.updateUser.mockRejectedValue(new Error('network'));
      (manager as unknown as { getRepository: unknown }).getRepository =
        jest.fn(() => ({ findOne: jest.fn().mockResolvedValue(dadoDeBaja()) }));
      const error = (await service.restore('u-1').catch((e: unknown) => e)) as {
        response: { message: string };
      };
      expect(error.response.message).toContain('sigue dada de baja');
      expect(error.response.message).not.toContain('No se restauró nada');
    });

    it('el lock del plan va ANTES de la regla sobre la cuenta (que toma el de roles) y del FOR UPDATE', async () => {
      const orden: string[] = [];
      topes.asegurarLugar.mockImplementation(() => {
        orden.push('plan');
        return Promise.resolve();
      });
      const autorizar = jest.fn(() => {
        orden.push('autorizar');
        return Promise.resolve();
      });
      manager.query.mockImplementation((sql: string) => {
        if (sql.includes('FOR UPDATE')) orden.push('for-update');
        return Promise.resolve(
          sql.includes('IS NOT NULL AS deleted') ? [{ deleted: true }] : [],
        );
      });
      await service.restore('u-1', { autorizar });
      expect(orden.slice(0, 3)).toEqual(['plan', 'autorizar', 'for-update']);
    });

    it('Firebase se habilita DESPUÉS del commit, no con los locks tomados', async () => {
      let transaccionTerminada = false;
      dataSource.transaction.mockImplementation(
        async (fn: (m: unknown) => Promise<unknown>) => {
          const r = await fn(manager);
          transaccionTerminada = true;
          return r;
        },
      );
      firebase.updateUser.mockImplementation(() => {
        expect(transaccionTerminada).toBe(true);
        return Promise.resolve({});
      });
      await service.restore('u-1');
      expect(firebase.updateUser).toHaveBeenCalledTimes(1);
    });

    it('si Firebase falla: 503 AUTH_PROVIDER_UNAVAILABLE y la restauración se deshace en otra transacción (usuario de baja otra vez, legajo y vehículo por sus eventos)', async () => {
      firebase.updateUser.mockRejectedValue(new Error('network'));
      const registrados: Array<{ evento: string; extra: unknown[] }> = [];
      eventos.emitAsync.mockImplementation(
        (evento: string, payload: { sinChequeos?: boolean }) => {
          registrados.push({ evento, extra: [payload.sinChequeos] });
          return Promise.resolve([]);
        },
      );
      (manager as unknown as { getRepository: unknown }).getRepository =
        jest.fn(() => ({
          findOne: jest.fn().mockResolvedValue(dadoDeBaja()),
        }));
      await expect(service.restore('u-1')).rejects.toMatchObject({
        status: 503,
        response: { code: 'AUTH_PROVIDER_UNAVAILABLE' },
      });
      expect(dataSource.transaction).toHaveBeenCalledTimes(2);
      expect(manager.softRemove).toHaveBeenCalledTimes(1);
      // La baja de vuelta, SIN las condiciones de una baja nueva.
      expect(registrados.slice(-2)).toEqual([
        { evento: 'chofer.dado-de-baja', extra: [undefined] },
        { evento: 'usuario.dado-de-baja', extra: [true] },
      ]);
    });

    it('devuelve el legajo y el vehículo por sus eventos, dentro de la transacción y después de restaurar al usuario', async () => {
      const registrados: string[] = [];
      eventos.emitAsync.mockImplementation((evento: string) => {
        registrados.push(evento);
        return Promise.resolve([]);
      });
      await service.restore('u-1');
      expect(registrados).toEqual(['chofer.restaurado', 'usuario.restaurado']);
      const [evento] = (
        eventos.emitAsync.mock.calls as unknown as [
          string,
          { deliveryId: string; bajaAt: Date; manager: unknown },
        ][]
      )[0].slice(1);
      expect(evento).toMatchObject({
        deliveryId: 'dl-1',
        bajaAt: baja,
        manager,
      });
    });

    it('un cliente (sin chofer) sólo emite el evento del usuario', async () => {
      users.findOne.mockResolvedValue(
        dadoDeBaja({ role: { type: RoleType.CUSTOMER }, delivery: null }),
      );
      await service.restore('u-1');
      expect(
        (eventos.emitAsync.mock.calls as unknown[][]).map((c) => c[0]),
      ).toEqual(['usuario.restaurado']);
    });

    it('sin cuenta de Firebase no la toca', async () => {
      users.findOne.mockResolvedValue(dadoDeBaja({ firebaseUid: null }));
      await service.restore('u-1');
      expect(firebase.updateUser).not.toHaveBeenCalled();
    });

    it('la regla de autoridad corre dentro de la transacción, antes de escribir', async () => {
      const autorizar = jest.fn().mockRejectedValue(new ForbiddenException());
      await expect(
        service.restore('u-1', { autorizar }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(autorizar).toHaveBeenCalledWith(manager);
      expect(restaurados).toEqual([]);
    });
  });

  describe('administradores generales (avisos de leads)', () => {
    function conConsulta(resultado: { many?: unknown[]; count?: number }) {
      const qb: Record<string, jest.Mock> = {};
      for (const m of [
        'innerJoin',
        'where',
        'andWhere',
        'orderBy',
        'addOrderBy',
      ]) {
        qb[m] = jest.fn().mockReturnValue(qb);
      }
      qb.getMany = jest.fn().mockResolvedValue(resultado.many ?? []);
      qb.getCount = jest.fn().mockResolvedValue(resultado.count ?? 0);
      (
        users as unknown as { createQueryBuilder: jest.Mock }
      ).createQueryBuilder = jest.fn().mockReturnValue(qb);
      return qb;
    }

    it('emailsDeSuperAdmins: sólo los activos, sin repetidos ni vacíos', async () => {
      const qb = conConsulta({
        many: [
          { email: 'a@orix.com' },
          { email: 'a@orix.com' },
          { email: null },
          { email: 'b@orix.com' },
        ],
      });
      await expect(service.emailsDeSuperAdmins()).resolves.toEqual([
        'a@orix.com',
        'b@orix.com',
      ]);
      expect(qb.where).toHaveBeenCalledWith('r.type = :tipo', {
        tipo: RoleType.SUPER_ADMIN,
      });
      expect(qb.andWhere).toHaveBeenCalledWith('u.blocked = false');
    });

    it('superAdminsActivos: sólo administradores generales sin bloquear, por nombre', async () => {
      const qb = conConsulta({ many: [{ userId: 'u1' }] });
      await expect(service.superAdminsActivos()).resolves.toEqual([
        { userId: 'u1' },
      ]);
      expect(qb.where).toHaveBeenCalledWith('r.type = :tipo', {
        tipo: RoleType.SUPER_ADMIN,
      });
      expect(qb.andWhere).toHaveBeenCalledWith('u.blocked = false');
      expect(qb.orderBy).toHaveBeenCalledWith('u.fullName', 'ASC');
    });

    it('esSuperAdminActivo: true con uno, false sin ninguno', async () => {
      const qb = conConsulta({ count: 1 });
      await expect(service.esSuperAdminActivo('u1')).resolves.toBe(true);
      expect(qb.where).toHaveBeenCalledWith('u.userId = :userId', {
        userId: 'u1',
      });
      conConsulta({ count: 0 });
      await expect(service.esSuperAdminActivo('u2')).resolves.toBe(false);
    });
  });
});
