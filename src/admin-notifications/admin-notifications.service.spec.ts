import { ContextoDeTraza } from '../common/traza/contexto-de-traza';
import { NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager, IsNull, Repository } from 'typeorm';
import { AdminService } from '../admin/admin.service';
import { EmailSenderPort } from '../email/ports/email-sender.port';
import { EnlacesDeLaApp } from '../email/enlaces-de-la-app';
import { MarcasDeCorreo } from '../email/marcas-de-correo.service';
import { marcaDeDistribuidora } from '../email/layout/marca-de-correo';
import { NotificarAdminEvent } from '../common/events/notificar-admin.event';
import { AdminNotificationsService } from './admin-notifications.service';
import { AdminNotification } from './entities/admin-notification.entity';
import { AdminNotificationRead } from './entities/admin-notification-read.entity';

const DUPLICADO = Object.assign(new Error('duplicate key'), { code: '23505' });

function evento(
  parcial: Partial<NotificarAdminEvent> = {},
): NotificarAdminEvent {
  return Object.assign(
    new NotificarAdminEvent(
      'd1',
      'claim_created',
      'Nuevo reclamo',
      'Cuerpo',
      { entity: 'claim', id: 'c-1' },
      false,
      'claim:c-1',
    ),
    parcial,
  );
}

function fila(
  id: string,
  createdAt = '2026-10-28T12:00:00Z',
): AdminNotification {
  return {
    notificationId: id,
    distributorId: 'd1',
    kind: 'claim_created',
    title: 'Nuevo reclamo',
    body: 'Cuerpo',
    linkEntity: 'claim',
    linkId: 'c-1',
    dedupeKey: `claim:${id}`,
    email: false,
    emailedAt: null,
    createdAt: new Date(createdAt),
    traceId: null,
    recipientUserId: null,
  };
}

/** QueryBuilder simulado: encadena y registra los `where`. */
function qbFalso(opciones: {
  getMany?: unknown[];
  getManyAndCount?: [unknown[], number];
  getOne?: unknown;
  getCount?: number;
}) {
  const qb: Record<string, jest.Mock> = {};
  for (const m of [
    'where',
    'andWhere',
    'select',
    'orderBy',
    'addOrderBy',
    'take',
    'skip',
  ]) {
    qb[m] = jest.fn(() => qb);
  }
  qb.getMany = jest.fn().mockResolvedValue(opciones.getMany ?? []);
  qb.getManyAndCount = jest
    .fn()
    .mockResolvedValue(opciones.getManyAndCount ?? [[], 0]);
  qb.getOne = jest.fn().mockResolvedValue(opciones.getOne ?? null);
  qb.getCount = jest.fn().mockResolvedValue(opciones.getCount ?? 0);
  return qb;
}

describe('AdminNotificationsService', () => {
  let avisos: {
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let lecturas: {
    find: jest.Mock;
    findOneBy: jest.Mock;
    findOneByOrFail: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    insert: jest.Mock;
  };
  let service: AdminNotificationsService;
  let emailSender: { send: jest.Mock };
  let admins: { emailsDeAdminsActivos: jest.Mock };
  let manager: EntityManager;
  let savepoints: jest.Mock;
  let orden: string[];

  beforeEach(() => {
    avisos = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((x: Partial<AdminNotification>) => x),
      save: jest.fn((x: Partial<AdminNotification>) =>
        Promise.resolve({ ...x, notificationId: 'n-1' }),
      ),
      createQueryBuilder: jest.fn(),
    };
    lecturas = {
      find: jest.fn().mockResolvedValue([]),
      findOneBy: jest.fn().mockResolvedValue(null),
      findOneByOrFail: jest.fn(),
      create: jest.fn((x: Partial<AdminNotificationRead>) => x),
      save: jest.fn((x: unknown) => Promise.resolve(x)),
      insert: jest.fn().mockResolvedValue({}),
    };
    orden = [];
    savepoints = jest.fn((fn: (tx: EntityManager) => Promise<unknown>) =>
      fn(manager),
    );
    manager = {
      getRepository: jest.fn(() => avisos),
      transaction: savepoints,
    } as unknown as EntityManager;
    const dataSource = {
      transaction: (fn: (tx: EntityManager) => Promise<unknown>) => {
        orden.push('transaccion');
        return fn(manager);
      },
    } as unknown as DataSource;
    admins = {
      emailsDeAdminsActivos: jest.fn(() => {
        orden.push('admins');
        return Promise.resolve([]);
      }),
    };
    emailSender = { send: jest.fn().mockResolvedValue(undefined) };
    service = new AdminNotificationsService(
      dataSource,
      avisos as unknown as Repository<AdminNotification>,
      lecturas as unknown as Repository<AdminNotificationRead>,
      admins as unknown as AdminService,
      emailSender as unknown as EmailSenderPort,
      {
        panel: (ruta: string) => `https://panel.test/${ruta}`,
      } as unknown as EnlacesDeLaApp,
      {
        deDistribuidora: jest
          .fn()
          .mockResolvedValue(marcaDeDistribuidora('Gas del Sur', {})),
      } as unknown as MarcasDeCorreo,
    );
  });

  describe('registrar', () => {
    it('con un manager guarda en la transacción de quien llama, no con el repositorio propio', async () => {
      const enLaTransaccion = {
        findOne: jest.fn().mockResolvedValue(null),
        create: jest.fn((x: Partial<AdminNotification>) => x),
        save: jest.fn((x: Partial<AdminNotification>) =>
          Promise.resolve({ ...x, notificationId: 'n-tx' }),
        ),
      };
      const savepoint = { getRepository: jest.fn(() => enLaTransaccion) };
      const transaccion = jest.fn(
        (fn: (m: typeof savepoint) => Promise<unknown>) => fn(savepoint),
      );
      const manager = {
        getRepository: jest.fn(() => enLaTransaccion),
        transaction: transaccion,
      } as unknown as EntityManager;

      const guardado = await service.registrar(evento(), manager);

      expect(guardado?.notificationId).toBe('n-tx');
      expect(enLaTransaccion.save).toHaveBeenCalledTimes(1);
      expect(transaccion).toHaveBeenCalledTimes(1);
      expect(avisos.save).not.toHaveBeenCalled();
      expect(avisos.findOne).not.toHaveBeenCalled();
    });

    it('con un manager, un aviso repetido (23505) se descarta en su savepoint y no rompe la transacción de quien llama', async () => {
      const duplicado = Object.assign(new Error('duplicate key'), {
        driverError: { code: '23505' },
        code: '23505',
      });
      const enLaTransaccion = {
        findOne: jest.fn().mockResolvedValue(null),
        create: jest.fn((x: Partial<AdminNotification>) => x),
        save: jest.fn().mockRejectedValue(duplicado),
      };
      const transaccion = jest.fn(
        (
          fn: (m: {
            getRepository: () => typeof enLaTransaccion;
          }) => Promise<unknown>,
        ) => fn({ getRepository: () => enLaTransaccion }),
      );
      const manager = {
        getRepository: jest.fn(() => enLaTransaccion),
        transaction: transaccion,
      } as unknown as EntityManager;

      await expect(service.registrar(evento(), manager)).resolves.toBeNull();
      // El guardado fue dentro del savepoint, no directo sobre la transacción de quien llama.
      expect(transaccion).toHaveBeenCalledTimes(1);
    });

    it('encola un correo por admin con la transacción del aviso, sin marcar emailed_at (lo marca la cola al enviar)', async () => {
      admins.emailsDeAdminsActivos.mockResolvedValue(['A@x.com', 'b@x.com']);

      const guardado = await service.registrar(evento({ email: true }));

      expect(emailSender.send).toHaveBeenCalledTimes(2);
      expect(emailSender.send).toHaveBeenCalledWith(
        expect.objectContaining({
          manager,
          adminNotificationId: 'n-1',
          dedupeKey: 'admin-notification:n-1:a@x.com',
        }),
      );
      expect(avisos.save).toHaveBeenCalledTimes(1);
      expect(guardado?.emailedAt).toBeNull();
    });

    it('lee los admins antes de abrir la transacción (dentro, otra conexión del pool podría no llegar nunca)', async () => {
      admins.emailsDeAdminsActivos.mockImplementation(() => {
        orden.push('admins');
        return Promise.resolve(['a@x.com']);
      });

      await service.registrar(evento({ email: true }));

      expect(orden).toEqual(['admins', 'transaccion']);
    });

    it('si encolar falla, el aviso queda en la bandeja igual (sin correo) y no se propaga', async () => {
      admins.emailsDeAdminsActivos.mockResolvedValue(['a@x.com']);
      emailSender.send.mockRejectedValue(new Error('cola caída'));

      const guardado = await service.registrar(evento({ email: true }));

      expect(guardado?.notificationId).toBe('n-1');
      // El encolado fue en su savepoint: deshacerlo no deshace el aviso.
      expect(savepoints).toHaveBeenCalledTimes(1);
    });

    it('el correo lleva el enlace al panel; sin destino, sin enlace', async () => {
      admins.emailsDeAdminsActivos.mockResolvedValue(['a@x.com']);
      await service.registrar(evento({ email: true }));
      await service.registrar(evento({ email: true, link: null }));

      const [conDestino, sinDestino] = emailSender.send.mock.calls.map(
        ([correo]: [{ text: string }]) => correo.text,
      );
      expect(conDestino).toContain('https://panel.test/');
      expect(sinDestino).not.toContain('https://panel.test/');
    });

    it('un fallo al encolar que no es un Error también se registra sin romper', async () => {
      admins.emailsDeAdminsActivos.mockResolvedValue(['a@x.com']);
      emailSender.send.mockRejectedValue('cola caída');

      await expect(service.registrar(evento({ email: true }))).resolves.toEqual(
        expect.objectContaining({ notificationId: 'n-1' }),
      );
    });

    it('si no se pueden leer los admins, el aviso se guarda igual, sin correo', async () => {
      admins.emailsDeAdminsActivos.mockRejectedValue(new Error('base caída'));

      const guardado = await service.registrar(evento({ email: true }));

      expect(guardado?.notificationId).toBe('n-1');
      expect(emailSender.send).not.toHaveBeenCalled();
    });

    it('un aviso sin correo, para una persona o de la plataforma no busca admins ni encola', async () => {
      await service.registrar(evento());
      await service.registrar(evento({ email: true, recipientUserId: 'u2' }));
      await service.registrar(evento({ email: true, distributorId: null }));

      expect(admins.emailsDeAdminsActivos).not.toHaveBeenCalled();
      expect(emailSender.send).not.toHaveBeenCalled();
    });

    it('un aviso repetido no lee admins ni abre transacción', async () => {
      avisos.findOne.mockResolvedValue({ notificationId: 'previo' });

      await service.registrar(evento({ email: true }));

      expect(admins.emailsDeAdminsActivos).not.toHaveBeenCalled();
      expect(orden).toEqual([]);
    });
    it('guarda el aviso con save (así lo audita la base) y devuelve la fila', async () => {
      const guardado = await service.registrar(evento());

      expect(avisos.save).toHaveBeenCalledWith(
        expect.objectContaining({
          distributorId: 'd1',
          kind: 'claim_created',
          linkEntity: 'claim',
          linkId: 'c-1',
          dedupeKey: 'claim:c-1',
          email: false,
        }),
      );
      expect(guardado?.notificationId).toBe('n-1');
    });

    it('guarda la traza de quien pidió el aviso, capturada al crear el evento (monitor O1)', async () => {
      const conTraza = ContextoDeTraza.abrir(
        { traceId: 'prueba-o1', origen: 'webhook' },
        () => evento(),
      );
      // El listener corre fuera de la traza: lo que vale es lo que trae el evento.
      expect(ContextoDeTraza.traceIdActual()).toBeNull();
      await service.registrar(conTraza);
      expect(avisos.save).toHaveBeenCalledWith(
        expect.objectContaining({ traceId: 'prueba-o1' }),
      );
    });

    it('un aviso pedido fuera de una traza queda sin traza', async () => {
      await service.registrar(evento());
      expect(avisos.save).toHaveBeenCalledWith(
        expect.objectContaining({ traceId: null }),
      );
    });

    it('si esa distribuidora ya tiene la dedupeKey, no guarda y devuelve null', async () => {
      avisos.findOne.mockResolvedValue({ notificationId: 'previo' });

      expect(await service.registrar(evento())).toBeNull();
      expect(avisos.save).not.toHaveBeenCalled();
    });

    it('la búsqueda del repetido es por distribuidora y clave', async () => {
      await service.registrar(evento());

      expect(avisos.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { distributorId: 'd1', dedupeKey: 'claim:c-1' },
        }),
      );
    });

    it('un aviso de la plataforma (sin distribuidora) busca el repetido con IS NULL, no en todas las empresas', async () => {
      await service.registrar(evento({ distributorId: null }));

      expect(avisos.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { distributorId: IsNull(), dedupeKey: 'claim:c-1' },
        }),
      );
      expect(avisos.create).toHaveBeenCalledWith(
        expect.objectContaining({ distributorId: null }),
      );
    });

    it('si dos emisores chocan en el único de la base (23505), el segundo es un repetido', async () => {
      avisos.save.mockRejectedValue(DUPLICADO);

      expect(await service.registrar(evento())).toBeNull();
    });

    it('otro error de la base se propaga', async () => {
      avisos.save.mockRejectedValue(new Error('base caída'));

      await expect(service.registrar(evento())).rejects.toThrow('base caída');
    });

    it('guarda el destinatario del aviso para una persona (o nulo, para todos)', async () => {
      await service.registrar(evento());
      expect(avisos.save).toHaveBeenLastCalledWith(
        expect.objectContaining({ recipientUserId: null }),
      );
      await service.registrar(
        new NotificarAdminEvent(
          'd1',
          'chat_mention',
          'Te mencionaron',
          'Nota',
          { entity: 'conversation', id: 'c-1' },
          false,
          'chat-mention:m:u2',
          null,
          'u2',
        ),
      );
      expect(avisos.save).toHaveBeenLastCalledWith(
        expect.objectContaining({ recipientUserId: 'u2' }),
      );
    });

    it('sin destino guarda los dos campos del link en null', async () => {
      await service.registrar(evento({ link: null }));

      expect(avisos.save).toHaveBeenCalledWith(
        expect.objectContaining({ linkEntity: null, linkId: null }),
      );
    });

    it('recorta el título a la columna', async () => {
      await service.registrar(evento({ title: 'x'.repeat(300) }));

      const [guardado] = avisos.save.mock.calls[0] as [AdminNotification];
      expect(guardado.title).toHaveLength(160);
    });
  });

  describe('listar', () => {
    it('acota a la distribuidora y devuelve el readAt de quien consulta', async () => {
      const leidoEn = new Date('2026-10-28T13:00:00Z');
      const qb = qbFalso({
        getManyAndCount: [[fila('n-1'), fila('n-2')], 2],
      });
      avisos.createQueryBuilder.mockReturnValue(qb);
      lecturas.find.mockResolvedValue([
        { notificationId: 'n-1', userId: 'u1', readAt: leidoEn },
      ]);

      const res = await service.listar('u1', 'd1', {
        limit: 20,
        offset: 0,
      });

      expect(qb.where).toHaveBeenCalledWith(
        'n.distributorId = :distributorId',
        {
          distributorId: 'd1',
        },
      );
      expect(res.total).toBe(2);
      expect(res.items.map((i) => [i.id, i.readAt])).toEqual([
        ['n-1', leidoEn],
        ['n-2', null],
      ]);
      expect(res.items[0].link).toEqual({ entity: 'claim', id: 'c-1' });
    });

    it('los avisos para una persona (mención en el chat, 4a): los ve sólo ella; los de todos, todos', async () => {
      const qb = qbFalso({});
      avisos.createQueryBuilder.mockReturnValue(qb);

      await service.listar('u1', 'd1', { limit: 20, offset: 0 });

      expect(qb.andWhere).toHaveBeenCalledWith(
        '(n.recipientUserId IS NULL OR n.recipientUserId = :destinatario)',
        { destinatario: 'u1' },
      );
    });

    it.each([
      [
        'contarSinLeer',
        (x: AdminNotificationsService) => x.contarSinLeer('u2', 'd1'),
      ],
      [
        'marcarLeido',
        (x: AdminNotificationsService) =>
          x.marcarLeido('u2', 'd1', 'n-1').catch(() => undefined),
      ],
      [
        'marcarTodosLeidos',
        (x: AdminNotificationsService) => x.marcarTodosLeidos('u2', 'd1'),
      ],
    ])(
      '%s también deja afuera los avisos para otra persona',
      async (_caso, fn) => {
        const qb = qbFalso({});
        avisos.createQueryBuilder.mockReturnValue(qb);
        await fn(service);
        expect(qb.andWhere).toHaveBeenCalledWith(
          '(n.recipientUserId IS NULL OR n.recipientUserId = :destinatario)',
          { destinatario: 'u2' },
        );
      },
    );

    it('las lecturas que se piden son las del usuario que consulta', async () => {
      avisos.createQueryBuilder.mockReturnValue(
        qbFalso({ getManyAndCount: [[fila('n-1')], 1] }),
      );

      await service.listar('u-otro', 'd1', { limit: 20, offset: 0 });

      expect(lecturas.find).toHaveBeenCalledWith({
        where: expect.objectContaining({ userId: 'u-otro' }) as unknown,
      });
    });

    it('el super admin fuera de soporte ve la bandeja de plataforma: nunca la de una empresa', async () => {
      const qb = qbFalso({});
      avisos.createQueryBuilder.mockReturnValue(qb);

      await service.listar('u1', null, { limit: 20, offset: 0 });

      expect(qb.where).toHaveBeenCalledWith('n.distributorId IS NULL');
    });

    it('unread=true filtra los que el usuario no leyó; unread=false, los que sí', async () => {
      const sinLeer = qbFalso({});
      avisos.createQueryBuilder.mockReturnValueOnce(sinLeer);
      await service.listar('u1', 'd1', { unread: true, limit: 20, offset: 0 });
      const leidos = qbFalso({});
      avisos.createQueryBuilder.mockReturnValueOnce(leidos);
      await service.listar('u1', 'd1', { unread: false, limit: 20, offset: 0 });

      expect(sinLeer.andWhere).toHaveBeenCalledWith(
        expect.stringMatching(/^NOT EXISTS/),
        { userId: 'u1' },
      );
      expect(leidos.andWhere).toHaveBeenCalledWith(
        expect.stringMatching(/^EXISTS/),
        { userId: 'u1' },
      );
    });

    it('los más nuevos primero y con la paginación pedida', async () => {
      const qb = qbFalso({});
      avisos.createQueryBuilder.mockReturnValue(qb);

      await service.listar('u1', 'd1', { limit: 5, offset: 10 });

      expect(qb.orderBy).toHaveBeenCalledWith('n.createdAt', 'DESC');
      expect(qb.take).toHaveBeenCalledWith(5);
      expect(qb.skip).toHaveBeenCalledWith(10);
    });

    it('sin resultados no consulta lecturas', async () => {
      avisos.createQueryBuilder.mockReturnValue(qbFalso({}));

      await service.listar('u1', 'd1', { limit: 20, offset: 0 });

      expect(lecturas.find).not.toHaveBeenCalled();
    });
  });

  describe('la bandeja por tema (v3)', () => {
    it('cada aviso lleva su category según el registro; un tipo desconocido es operations', async () => {
      const proceso = { ...fila('n-1'), kind: 'server_gap' };
      const desconocido = { ...fila('n-2'), kind: 'algo_que_no_existe' };
      avisos.createQueryBuilder.mockReturnValue(
        qbFalso({ getManyAndCount: [[proceso, desconocido, fila('n-3')], 3] }),
      );
      const r = await service.listarV3('u1', null, { limit: 20, offset: 0 });
      expect(r.items.map((i) => i.category)).toEqual([
        'processes',
        'operations',
        'operations',
      ]);
    });

    it('la v2 está congelada: sus avisos no traen category ni el conteo byCategory', async () => {
      avisos.createQueryBuilder.mockReturnValueOnce(
        qbFalso({ getManyAndCount: [[fila('n-1')], 1] }),
      );
      const lista = await service.listar('u1', 'd1', { limit: 20, offset: 0 });
      expect(lista.items[0]).not.toHaveProperty('category');
      avisos.createQueryBuilder.mockReturnValueOnce(qbFalso({ getCount: 2 }));
      expect(await service.contarSinLeer('u1', 'd1')).toEqual({ count: 2 });
    });

    it('category=processes filtra por los tipos del tema y se combina con unread y la paginación', async () => {
      const qb = qbFalso({});
      avisos.createQueryBuilder.mockReturnValue(qb);
      await service.listarV3('u1', null, {
        category: 'processes',
        unread: true,
        limit: 5,
        offset: 10,
      });
      expect(qb.andWhere).toHaveBeenCalledWith('n.kind IN (:...tiposDelTema)', {
        tiposDelTema: expect.arrayContaining([
          'process_run_alert',
          'server_gap',
        ]) as string[],
      });
      expect(qb.andWhere).toHaveBeenCalledWith(
        expect.stringMatching(/^NOT EXISTS/),
        { userId: 'u1' },
      );
      expect(qb.take).toHaveBeenCalledWith(5);
      expect(qb.skip).toHaveBeenCalledWith(10);
    });

    it('category=operations incluye lo que el registro no conoce: se pide por exclusión', async () => {
      const qb = qbFalso({});
      avisos.createQueryBuilder.mockReturnValue(qb);
      await service.listarV3('u1', 'd1', {
        category: 'operations',
        limit: 20,
        offset: 0,
      });
      const [sql, params] = qb.andWhere.mock.calls.find(([s]) =>
        String(s).includes('NOT IN'),
      ) as [string, { tiposDeOtrosTemas: string[] }];
      expect(sql).toBe('n.kind NOT IN (:...tiposDeOtrosTemas)');
      expect(params.tiposDeOtrosTemas).toContain('server_gap');
      expect(params.tiposDeOtrosTemas).not.toContain('claim_created');
    });

    it('sin category no agrega ningún filtro por tipo', async () => {
      const qb = qbFalso({});
      avisos.createQueryBuilder.mockReturnValue(qb);
      await service.listarV3('u1', 'd1', { limit: 20, offset: 0 });
      expect(qb.andWhere).not.toHaveBeenCalledWith(
        expect.stringContaining('n.kind'),
        expect.anything(),
      );
    });

    it('unread-count trae las seis categorías (en 0 si no hay) y la suma', async () => {
      const qb = qbFalso({});
      qb.addSelect = jest.fn(() => qb);
      qb.groupBy = jest.fn(() => qb);
      qb.getRawMany = jest.fn().mockResolvedValue([
        { kind: 'process_run_alert', cantidad: '3' },
        { kind: 'server_gap', cantidad: '1' },
        { kind: 'lead_created', cantidad: '2' },
        { kind: 'claim_created', cantidad: '4' },
        { kind: 'algo_que_no_existe', cantidad: '1' },
      ]);
      avisos.createQueryBuilder.mockReturnValue(qb);
      expect(await service.contarSinLeerV3('u1', null)).toEqual({
        count: 11,
        byCategory: {
          processes: 4,
          leads: 2,
          support: 0,
          companies: 0,
          integrations: 0,
          operations: 5,
        },
      });
      expect(qb.where).toHaveBeenCalledWith('n.distributorId IS NULL');
    });

    it('unread-count sin avisos trae todo en 0', async () => {
      const qb = qbFalso({});
      qb.addSelect = jest.fn(() => qb);
      qb.groupBy = jest.fn(() => qb);
      qb.getRawMany = jest.fn().mockResolvedValue([]);
      avisos.createQueryBuilder.mockReturnValue(qb);
      const r = await service.contarSinLeerV3('u1', 'd1');
      expect(r.count).toBe(0);
      expect(Object.keys(r.byCategory)).toHaveLength(6);
    });

    it('read-all con category marca sólo ese tema; sin category, todos', async () => {
      const conTema = qbFalso({ getMany: [fila('n-1')] });
      avisos.createQueryBuilder.mockReturnValueOnce(conTema);
      await service.marcarTodosLeidos('u1', null, 'leads');
      expect(conTema.andWhere).toHaveBeenCalledWith(
        'n.kind IN (:...tiposDelTema)',
        {
          tiposDelTema: ['lead_created', 'lead_resubmitted', 'lead_untouched'],
        },
      );
      const sinTema = qbFalso({ getMany: [fila('n-1')] });
      avisos.createQueryBuilder.mockReturnValueOnce(sinTema);
      await service.marcarTodosLeidos('u1', null);
      expect(sinTema.andWhere).not.toHaveBeenCalledWith(
        expect.stringContaining('n.kind'),
        expect.anything(),
      );
    });

    it('marcarLeidoV3 devuelve el aviso con su category', async () => {
      avisos.createQueryBuilder.mockReturnValue(
        qbFalso({ getOne: { ...fila('n-1'), kind: 'lead_created' } }),
      );
      lecturas.findOneBy.mockResolvedValue({
        readAt: new Date('2026-10-28T13:00:00Z'),
      });
      const r = await service.marcarLeidoV3('u1', 'd1', 'n-1');
      expect(r.category).toBe('leads');
    });
  });

  describe('contarSinLeer', () => {
    it('cuenta los de su alcance que ese usuario no leyó', async () => {
      const qb = qbFalso({ getCount: 3 });
      avisos.createQueryBuilder.mockReturnValue(qb);

      expect(await service.contarSinLeer('u1', 'd1')).toEqual({ count: 3 });
      expect(qb.andWhere).toHaveBeenCalledWith(
        expect.stringMatching(/^NOT EXISTS/),
        { userId: 'u1' },
      );
    });
  });

  describe('marcarLeido', () => {
    it('un aviso de otra distribuidora (o inexistente) es 404 y no marca nada', async () => {
      const qb = qbFalso({ getOne: null });
      avisos.createQueryBuilder.mockReturnValue(qb);

      await expect(
        service.marcarLeido('u1', 'd2', 'n-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(qb.where).toHaveBeenCalledWith(
        'n.distributorId = :distributorId',
        {
          distributorId: 'd2',
        },
      );
      expect(lecturas.save).not.toHaveBeenCalled();
    });

    it('guarda la lectura de ESE usuario con save', async () => {
      avisos.createQueryBuilder.mockReturnValue(
        qbFalso({ getOne: fila('n-1') }),
      );

      const res = await service.marcarLeido('u1', 'd1', 'n-1');

      expect(lecturas.save).toHaveBeenCalledWith(
        expect.objectContaining({ notificationId: 'n-1', userId: 'u1' }),
      );
      expect(res.readAt).toBeInstanceOf(Date);
    });

    it('es idempotente: si ya estaba leído devuelve la fecha original sin guardar', async () => {
      const original = new Date('2026-10-28T10:00:00Z');
      avisos.createQueryBuilder.mockReturnValue(
        qbFalso({ getOne: fila('n-1') }),
      );
      lecturas.findOneBy.mockResolvedValue({ readAt: original });

      const res = await service.marcarLeido('u1', 'd1', 'n-1');

      expect(res.readAt).toBe(original);
      expect(lecturas.save).not.toHaveBeenCalled();
    });

    it('si otra solicitud lo marcó al mismo tiempo (23505), devuelve esa lectura', async () => {
      const otra = new Date('2026-10-28T10:00:00Z');
      avisos.createQueryBuilder.mockReturnValue(
        qbFalso({ getOne: fila('n-1') }),
      );
      lecturas.save.mockRejectedValue(DUPLICADO);
      lecturas.findOneByOrFail.mockResolvedValue({ readAt: otra });

      expect((await service.marcarLeido('u1', 'd1', 'n-1')).readAt).toBe(otra);
    });
  });

  describe('marcarTodosLeidos', () => {
    it('marca sólo los pendientes de su alcance, para su usuario', async () => {
      const qb = qbFalso({
        getMany: [fila('n-1'), fila('n-2')],
      });
      avisos.createQueryBuilder.mockReturnValue(qb);

      const res = await service.marcarTodosLeidos('u1', 'd1');

      expect(res).toEqual({ updated: 2 });
      expect(qb.where).toHaveBeenCalledWith(
        'n.distributorId = :distributorId',
        {
          distributorId: 'd1',
        },
      );
      expect(qb.andWhere).toHaveBeenCalledWith(
        expect.stringMatching(/^NOT EXISTS/),
        { userId: 'u1' },
      );
      const guardadas = lecturas.insert.mock.calls.map(
        ([l]) => l as AdminNotificationRead,
      );
      expect(guardadas.map((l) => [l.notificationId, l.userId])).toEqual([
        ['n-1', 'u1'],
        ['n-2', 'u1'],
      ]);
      // Siempre INSERT: nunca reescribe la fecha de una lectura que ya existía.
      expect(lecturas.save).not.toHaveBeenCalled();
    });

    it('sin pendientes devuelve 0 y no guarda', async () => {
      avisos.createQueryBuilder.mockReturnValue(qbFalso({ getMany: [] }));

      expect(await service.marcarTodosLeidos('u1', 'd1')).toEqual({
        updated: 0,
      });
      expect(lecturas.insert).not.toHaveBeenCalled();
    });

    it('si otra solicitud ya marcó uno (23505), se saltea ése y marca los demás', async () => {
      avisos.createQueryBuilder.mockReturnValue(
        qbFalso({ getMany: [fila('n-1'), fila('n-2'), fila('n-3')] }),
      );
      lecturas.insert
        .mockResolvedValueOnce({})
        .mockRejectedValueOnce(DUPLICADO)
        .mockResolvedValueOnce({});

      expect(await service.marcarTodosLeidos('u1', 'd1')).toEqual({
        updated: 2,
      });
      expect(lecturas.insert).toHaveBeenCalledTimes(3);
    });

    it('si el único que quedaba ya lo marcó otra solicitud, no suma nada', async () => {
      avisos.createQueryBuilder.mockReturnValue(
        qbFalso({ getMany: [fila('n-1')] }),
      );
      lecturas.insert.mockRejectedValue(DUPLICADO);

      expect(await service.marcarTodosLeidos('u1', 'd1')).toEqual({
        updated: 0,
      });
    });

    it('otro error de la base se propaga', async () => {
      avisos.createQueryBuilder.mockReturnValue(
        qbFalso({ getMany: [fila('n-1')] }),
      );
      lecturas.insert.mockRejectedValue(new Error('se cayó la base'));
      await expect(service.marcarTodosLeidos('u1', 'd1')).rejects.toThrow(
        'se cayó la base',
      );
    });
  });
});
