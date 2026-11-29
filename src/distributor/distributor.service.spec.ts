import { ConflictException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Repository } from 'typeorm';
import { EVENTO_NOTIFICAR_ADMIN } from '../common/events/notificar-admin.event';
import { DistributorService } from './distributor.service';
import { Distributor, DistributorStatus } from './entities/distributor.entity';
import { EVENTO_DISTRIBUIDORA_CREADA } from './events/distribuidora-creada.event';
import { crearValidationPipe } from '../common/validation/validation-pipe';
import { UpdateDistributorDto } from './dto/update-distributor.dto';

/**
 * La distribuidora es el tenant: el slug no se repite, una suspendida no
 * recibe pedidos, y los clientes viejos sin cabecera caen en la de por defecto.
 */
describe('DistributorService', () => {
  let service: DistributorService;
  let repo: {
    findOne: jest.Mock;
    findAndCount: jest.Mock;
    query: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    manager: { transaction: jest.Mock };
  };
  let eventos: { emit: jest.Mock };

  beforeEach(() => {
    repo = {
      findOne: jest.fn(),
      findAndCount: jest.fn().mockResolvedValue([[], 0]),
      query: jest.fn().mockResolvedValue([
        {
          sin_admins_ajenos: true,
          sin_clientes_ajenos: true,
          sin_pedidos: true,
        },
      ]),
      create: jest.fn((d: Partial<Distributor>) => d),
      save: jest.fn((d: Distributor) => Promise.resolve(d)),
      manager: { transaction: jest.fn() },
    };
    eventos = { emit: jest.fn() };
    service = new DistributorService(
      repo as unknown as Repository<Distributor>,
      { get: (_k: string, def: string) => def } as unknown as ConfigService,
      eventos as unknown as EventEmitter2,
    );
  });

  it('al crear se avisa con un evento, para quien siembre datos base', async () => {
    repo.findOne.mockResolvedValue(null);
    const creada = await service.create({ name: 'Nueva', slug: 'nueva' });
    expect(eventos.emit).toHaveBeenCalledWith(
      EVENTO_DISTRIBUIDORA_CREADA,
      expect.objectContaining({ distributorId: creada.distributorId }),
    );
  });

  it('no se repite el slug', async () => {
    repo.findOne.mockResolvedValue({ slug: 'demo' });
    await expect(
      service.create({ name: 'Otra', slug: 'demo' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  describe('el estado no se cambia por el ABM (USE_COMPANY_STATUS_ENDPOINT)', () => {
    const codigo = async (p: Promise<unknown>) =>
      p.then(
        () => null,
        (e: { getStatus(): number; getResponse(): { code?: string } }) => [
          e.getStatus(),
          e.getResponse().code,
        ],
      );

    it.each([['suspended'], ['active'], ['trial'], [null]])(
      'update con status %p: 400 sin tocar la base',
      async (status) => {
        expect(
          await codigo(service.update('d1', { name: 'X', status })),
        ).toEqual([400, 'USE_COMPANY_STATUS_ENDPOINT']);
        expect(repo.findOne).not.toHaveBeenCalled();
        expect(repo.save).not.toHaveBeenCalled();
      },
    );

    it('la validación deja llegar `status` al servicio (para el 400 con código) y sigue rechazando lo desconocido', async () => {
      const pipe = crearValidationPipe();
      const meta = { type: 'body' as const, metatype: UpdateDistributorDto };
      await expect(
        pipe.transform({ name: 'Gas Sur', status: 'suspended' }, meta),
      ).resolves.toMatchObject({ status: 'suspended' });
      await expect(
        pipe.transform({ name: 'Gas Sur', cualquiera: 1 }, meta),
      ).rejects.toMatchObject({ status: 400 });
    });

    it('update sin status: guarda lo demás y no escribe el estado', async () => {
      repo.findOne.mockResolvedValue({
        distributorId: 'd1',
        status: DistributorStatus.ACTIVE,
      });
      await service.update('d1', { name: 'Nuevo' });
      const guardada = (repo.save.mock.calls as Array<[Distributor]>)[0][0];
      expect(guardada).toMatchObject({ name: 'Nuevo', status: 'active' });
    });

    it('create suspendida: 400; create activa o sin estado, pasa', async () => {
      repo.findOne.mockResolvedValue(null);
      expect(
        await codigo(
          service.create({
            name: 'Nueva',
            slug: 'nueva',
            status: DistributorStatus.SUSPENDED,
          }),
        ),
      ).toEqual([400, 'USE_COMPANY_STATUS_ENDPOINT']);
      expect(repo.save).not.toHaveBeenCalled();
      await expect(
        service.create({
          name: 'Nueva',
          slug: 'nueva',
          status: DistributorStatus.ACTIVE,
        }),
      ).resolves.toMatchObject({ slug: 'nueva' });
    });
  });

  it('una distribuidora suspendida no está disponible', async () => {
    repo.findOne.mockResolvedValue({
      name: 'X',
      status: DistributorStatus.SUSPENDED,
    });
    await expect(service.assertActive('d1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('la de por defecto sale del slug configurado', async () => {
    repo.findOne.mockResolvedValue({ slug: 'demo' });
    await service.getDefault();
    expect(repo.findOne).toHaveBeenCalledWith({ where: { slug: 'demo' } });
  });

  it('sin la de por defecto, cae en la activa más antigua', async () => {
    repo.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({
      slug: 'otra',
    });
    await expect(service.getDefault()).resolves.toMatchObject({
      slug: 'otra',
    });
  });

  describe('empresa propia de la plataforma', () => {
    const ID = '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f';

    it('por slug: sólo una vigente con la marca', async () => {
      repo.findOne.mockResolvedValue({ distributorId: ID });
      await expect(
        service.empresaPropiaVigente(' prueba-orixtech '),
      ).resolves.toBe(ID);
      expect(repo.findOne).toHaveBeenCalledWith({
        select: { distributorId: true },
        where: {
          slug: 'prueba-orixtech',
          ownedByPlatform: true,
          createdByPlatform: true,
          status: DistributorStatus.ACTIVE,
        },
      });
    });

    it('por uuid: busca por id, con la misma marca y estado', async () => {
      repo.findOne.mockResolvedValue({ distributorId: ID });
      await expect(service.empresaPropiaVigente(ID)).resolves.toBe(ID);
      expect(repo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            distributorId: ID,
            ownedByPlatform: true,
            createdByPlatform: true,
            status: DistributorStatus.ACTIVE,
          },
        }),
      );
    });

    it('una que no es propia (o no existe, o está suspendida) da null', async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(service.empresaPropiaVigente('gas-andino')).resolves.toBe(
        null,
      );
    });

    it.each([
      ['un admin real', 'sin_admins_ajenos'],
      ['un cliente real', 'sin_clientes_ajenos'],
      ['un pedido de un cliente real', 'sin_pedidos'],
    ])(
      'con %s el acceso directo se corta en la request siguiente',
      async (_caso, condicion) => {
        repo.findOne.mockResolvedValue({ distributorId: ID });
        repo.query.mockResolvedValue([
          {
            sin_admins_ajenos: true,
            sin_clientes_ajenos: true,
            sin_pedidos: true,
            [condicion]: false,
          },
        ]);
        await expect(service.empresaPropiaVigente(ID)).resolves.toBe(null);
      },
    );

    it('en cada request sólo cuentan los pedidos de cuentas reales; al marcar, todos', async () => {
      repo.findOne.mockResolvedValue({ distributorId: ID });
      await service.empresaPropiaVigente(ID);
      expect(repo.query).toHaveBeenLastCalledWith(expect.any(String), [
        ID,
        false,
      ]);
      repo.findOne.mockResolvedValue({
        distributorId: ID,
        ownedByPlatform: false,
        createdByPlatform: true,
      });
      await service.marcarPropia(ID, true);
      expect(repo.query).toHaveBeenLastCalledWith(expect.any(String), [
        ID,
        true,
      ]);
    });

    it('un header vacío ni consulta', async () => {
      await expect(service.empresaPropiaVigente('  ')).resolves.toBe(null);
      expect(repo.findOne).not.toHaveBeenCalled();
    });

    it('marcar una prueba de plataforma: guarda y avisa a sus admins', async () => {
      repo.findOne.mockResolvedValue({
        distributorId: ID,
        ownedByPlatform: false,
        createdByPlatform: true,
      });
      await expect(service.marcarPropia(ID, true)).resolves.toMatchObject({
        ownedByPlatform: true,
      });
      expect(repo.save).toHaveBeenCalledWith(
        expect.objectContaining({ distributorId: ID, ownedByPlatform: true }),
      );
      expect(eventos.emit).toHaveBeenCalledWith(
        EVENTO_NOTIFICAR_ADMIN,
        expect.objectContaining({ distributorId: ID }),
      );
    });

    const rechazos: Array<{
      caso: string;
      createdByPlatform: boolean;
      elegible?: {
        sin_admins_ajenos: boolean;
        sin_clientes_ajenos: boolean;
        sin_pedidos: boolean;
      };
    }> = [
      { caso: 'no fue creada por la plataforma', createdByPlatform: false },
      {
        caso: 'tiene un admin ajeno',
        createdByPlatform: true,
        elegible: {
          sin_admins_ajenos: false,
          sin_clientes_ajenos: true,
          sin_pedidos: true,
        },
      },
      {
        caso: 'tiene un cliente ajeno',
        createdByPlatform: true,
        elegible: {
          sin_admins_ajenos: true,
          sin_clientes_ajenos: false,
          sin_pedidos: true,
        },
      },
      {
        caso: 'tiene pedidos',
        createdByPlatform: true,
        elegible: {
          sin_admins_ajenos: true,
          sin_clientes_ajenos: true,
          sin_pedidos: false,
        },
      },
    ];
    it.each(rechazos)('no marca si $caso', async (datos) => {
      repo.findOne.mockResolvedValueOnce({
        distributorId: ID,
        ownedByPlatform: false,
        createdByPlatform: datos.createdByPlatform,
      });
      if (datos.createdByPlatform) {
        repo.findOne.mockResolvedValueOnce({ distributorId: ID });
        repo.query.mockResolvedValueOnce([datos.elegible!]);
      }
      await expect(service.marcarPropia(ID, true)).rejects.toMatchObject({
        response: { statusCode: 409, code: 'COMPANY_NOT_PLATFORM_OWNED' },
      });
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('marcar con el mismo valor no escribe (idempotente)', async () => {
      repo.findOne.mockResolvedValue({
        distributorId: ID,
        ownedByPlatform: true,
        createdByPlatform: true,
      });
      await expect(service.marcarPropia(ID, true)).resolves.toMatchObject({
        ownedByPlatform: true,
      });
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('marcar una que no existe o está dada de baja: 404 COMPANY_NOT_FOUND', async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(service.marcarPropia(ID, true)).rejects.toMatchObject({
        response: { statusCode: 404, code: 'COMPANY_NOT_FOUND' },
      });
    });

    it('desmarcar siempre está permitido, aunque ya tenga datos reales', async () => {
      repo.findOne.mockResolvedValue({
        distributorId: ID,
        ownedByPlatform: true,
        createdByPlatform: false,
      });
      await expect(service.marcarPropia(ID, false)).resolves.toMatchObject({
        ownedByPlatform: false,
      });
      expect(repo.query).not.toHaveBeenCalled();
      expect(eventos.emit).toHaveBeenCalledWith(
        EVENTO_NOTIFICAR_ADMIN,
        expect.objectContaining({ distributorId: ID }),
      );
    });
  });

  describe('remove (baja de la empresa)', () => {
    const tx = () => ({
      softRemove: jest.fn().mockResolvedValue(undefined),
      query: jest.fn().mockResolvedValue([]),
    });

    it('cierra en la misma transacción las sesiones del personal (admins y choferes) con company_removed', async () => {
      const m = tx();
      repo.findOne.mockResolvedValue({ distributorId: 'd1' });
      repo.manager.transaction.mockImplementation(
        (fn: (x: unknown) => Promise<unknown>) => fn(m),
      );
      await service.remove('d1');
      expect(m.softRemove).toHaveBeenCalledWith({ distributorId: 'd1' });
      const [sql, params] = m.query.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('FROM "admin"');
      expect(sql).toContain('FROM "delivery"');
      expect(sql).not.toContain('customer');
      expect(params).toEqual([expect.any(Date), 'company_removed', 'd1']);
      expect(m.softRemove.mock.invocationCallOrder[0]).toBeLessThan(
        m.query.mock.invocationCallOrder[0],
      );
    });

    it('si el cierre falla la transacción se propaga el error (la baja se revierte)', async () => {
      const m = tx();
      m.query.mockRejectedValue(new Error('base caída'));
      repo.findOne.mockResolvedValue({ distributorId: 'd1' });
      repo.manager.transaction.mockImplementation(
        (fn: (x: unknown) => Promise<unknown>) => fn(m),
      );
      await expect(service.remove('d1')).rejects.toThrow('base caída');
    });

    it('una empresa que no existe es 404 y no abre transacción', async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(service.remove('x')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(repo.manager.transaction).not.toHaveBeenCalled();
    });
  });
});
