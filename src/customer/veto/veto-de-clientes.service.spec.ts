import { NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import type { CustomersService } from '../customer.service';
import { CustomerVeto } from '../entities/customer-veto.entity';
import { VetoDeClientesService } from './veto-de-clientes.service';

const D = '3f1c5a52-6a3e-4d6c-9a0e-2f7b6a1d9c11';
const ADMIN = '0d6f0c34-8b7e-4c1a-9f3b-5a2e7d9c1b20';
const CLIENTE_ID = 'c-1';
const CLIENTE_USER = 'u-1';

const veto = (over: Partial<CustomerVeto> = {}): CustomerVeto =>
  ({
    vetoId: 'v-1',
    userId: CLIENTE_USER,
    distributorId: D,
    reason: 'Maltrató al chofer',
    vetoedByUserId: ADMIN,
    vetoedAt: new Date('2026-11-26T12:00:00Z'),
    liftedAt: null,
    liftedByUserId: null,
    ...over,
  }) as CustomerVeto;

describe('VetoDeClientesService', () => {
  let repo: {
    exists: jest.Mock;
    find: jest.Mock;
    findOne: jest.Mock;
    save: jest.Mock;
    create: jest.Mock;
    manager: { transaction: jest.Mock };
  };
  let customers: { findOne: jest.Mock; assertDeLaDistribuidora: jest.Mock };
  let service: VetoDeClientesService;

  beforeEach(() => {
    repo = {
      exists: jest.fn().mockResolvedValue(false),
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(),
      save: jest.fn((v: CustomerVeto) => Promise.resolve({ ...veto(), ...v })),
      create: jest.fn((v: Partial<CustomerVeto>) => v),
      manager: { transaction: jest.fn() },
    };
    repo.manager.transaction.mockImplementation(
      (fn: (m: unknown) => Promise<unknown>) =>
        fn({ getRepository: () => repo }),
    );
    customers = {
      findOne: jest.fn().mockResolvedValue({ userId: CLIENTE_USER }),
      assertDeLaDistribuidora: jest.fn().mockResolvedValue(undefined),
    };
    service = new VetoDeClientesService(
      repo as unknown as Repository<CustomerVeto>,
      customers as unknown as CustomersService,
    );
  });

  describe('estaVetado', () => {
    it('mira sólo el veto vigente (sin levantar) de esa empresa', async () => {
      repo.exists.mockResolvedValue(true);
      await expect(service.estaVetado(CLIENTE_USER, D)).resolves.toBe(true);
      const { where } = (
        repo.exists.mock.calls as [{ where: Record<string, unknown> }][]
      )[0][0];
      expect(where).toMatchObject({ userId: CLIENTE_USER, distributorId: D });
      expect(where.liftedAt).toBeDefined();
    });

    it('sin veto: false', async () => {
      await expect(service.estaVetado(CLIENTE_USER, D)).resolves.toBe(false);
    });
  });

  describe('vetar', () => {
    it('crea el veto con quién y por qué, para el usuario del cliente y la empresa', async () => {
      const dto = await service.vetar(
        CLIENTE_ID,
        D,
        ADMIN,
        'Maltrató al chofer',
      );
      expect(customers.assertDeLaDistribuidora).toHaveBeenCalledWith(
        { customer_id: CLIENTE_ID },
        D,
      );
      expect(repo.create).toHaveBeenCalledWith({
        userId: CLIENTE_USER,
        distributorId: D,
        reason: 'Maltrató al chofer',
        vetoedByUserId: ADMIN,
        liftedAt: null,
        liftedByUserId: null,
      });
      expect(dto).toMatchObject({
        userId: CLIENTE_USER,
        distributorId: D,
        reason: 'Maltrató al chofer',
        liftedAt: null,
      });
    });

    it('un cliente que no es de la empresa: 404 y no se crea nada', async () => {
      customers.assertDeLaDistribuidora.mockRejectedValue(
        new NotFoundException('Cliente no encontrado'),
      );
      await expect(
        service.vetar(CLIENTE_ID, D, ADMIN, 'x'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('ya vetado: 409 CUSTOMER_ALREADY_VETOED y no se duplica', async () => {
      repo.exists.mockResolvedValue(true);
      await expect(
        service.vetar(CLIENTE_ID, D, ADMIN, 'x'),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'CUSTOMER_ALREADY_VETOED' },
      });
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('la carrera que gana la restricción única sale como 409, no como 500', async () => {
      repo.save.mockRejectedValue({
        code: '23505',
        constraint: 'UQ_customer_veto_vigente',
      });
      await expect(
        service.vetar(CLIENTE_ID, D, ADMIN, 'x'),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'CUSTOMER_ALREADY_VETOED' },
      });
    });
  });

  describe('levantar', () => {
    it('marca cuándo y quién (no borra) y devuelve el veto levantado', async () => {
      const vigente = veto();
      repo.findOne.mockResolvedValue(vigente);
      const dto = await service.levantar(CLIENTE_ID, D, ADMIN);
      expect(vigente.liftedByUserId).toBe(ADMIN);
      expect(vigente.liftedAt).toBeInstanceOf(Date);
      expect(dto.liftedAt).toBeInstanceOf(Date);
      expect(dto.liftedByUserId).toBe(ADMIN);
      expect(dto.reason).toBe('Maltrató al chofer');
    });

    it('lo busca con lock, sólo el vigente de esa empresa', async () => {
      repo.findOne.mockResolvedValue(veto());
      await service.levantar(CLIENTE_ID, D, ADMIN);
      const arg = (
        repo.findOne.mock.calls as [
          { where: Record<string, unknown>; lock: unknown },
        ][]
      )[0][0];
      expect(arg.lock).toEqual({ mode: 'pessimistic_write' });
      expect(arg.where).toMatchObject({
        userId: CLIENTE_USER,
        distributorId: D,
      });
    });

    it('sin veto vigente: 409 CUSTOMER_NOT_VETOED', async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(
        service.levantar(CLIENTE_ID, D, ADMIN),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'CUSTOMER_NOT_VETOED' },
      });
    });

    it('vetado y después dado de baja de la cartera: se puede levantar (alcanza con que haya vetos de la cuenta)', async () => {
      customers.assertDeLaDistribuidora.mockRejectedValue(
        new NotFoundException('Cliente no encontrado'),
      );
      repo.exists.mockResolvedValue(true);
      repo.findOne.mockResolvedValue(veto());
      const dto = await service.levantar(CLIENTE_ID, D, ADMIN);
      expect(dto.liftedByUserId).toBe(ADMIN);
      expect(customers.assertDeLaDistribuidora).not.toHaveBeenCalled();
    });

    it('un cliente que no es de la empresa y nunca fue vetado: 404', async () => {
      customers.assertDeLaDistribuidora.mockRejectedValue(
        new NotFoundException('Cliente no encontrado'),
      );
      await expect(
        service.levantar(CLIENTE_ID, D, ADMIN),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('assertNoVetado', () => {
    it('vetado: 403 CUSTOMER_VETOED_IN_DISTRIBUTOR', async () => {
      repo.exists.mockResolvedValue(true);
      await expect(
        service.assertNoVetado(CLIENTE_USER, D),
      ).rejects.toMatchObject({
        status: 403,
        response: { code: 'CUSTOMER_VETOED_IN_DISTRIBUTOR' },
      });
    });

    it('no vetado: pasa', async () => {
      await expect(
        service.assertNoVetado(CLIENTE_USER, D),
      ).resolves.toBeUndefined();
    });
  });

  describe('historial y vigentesDe', () => {
    it('la historia trae vigentes y levantados, del más nuevo al más viejo', async () => {
      repo.find.mockResolvedValue([
        veto({ vetoId: 'v-2' }),
        veto({ vetoId: 'v-1', liftedAt: new Date(), liftedByUserId: ADMIN }),
      ]);
      const h = await service.historial(CLIENTE_ID, D);
      expect(h.map((x) => x.vetoId)).toEqual(['v-2', 'v-1']);
      expect(repo.find).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: CLIENTE_USER, distributorId: D },
          order: { vetoedAt: 'DESC', vetoId: 'ASC' },
        }),
      );
    });

    it('la historia se lee aunque ya no esté en la cartera, si tiene vetos', async () => {
      customers.assertDeLaDistribuidora.mockRejectedValue(
        new NotFoundException('Cliente no encontrado'),
      );
      repo.exists.mockResolvedValue(true);
      repo.find.mockResolvedValue([veto()]);
      await expect(service.historial(CLIENTE_ID, D)).resolves.toHaveLength(1);
    });

    it('la historia de un cliente ajeno: 404', async () => {
      customers.assertDeLaDistribuidora.mockRejectedValue(
        new NotFoundException('Cliente no encontrado'),
      );
      await expect(service.historial(CLIENTE_ID, D)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('vigentesDe indexa por usuario y no consulta con la lista vacía', async () => {
      repo.find.mockResolvedValue([veto()]);
      const m = await service.vigentesDe([CLIENTE_USER, 'otro'], D);
      expect([...m.keys()]).toEqual([CLIENTE_USER]);
      repo.find.mockClear();
      expect((await service.vigentesDe([], D)).size).toBe(0);
      expect(repo.find).not.toHaveBeenCalled();
    });
  });
});
