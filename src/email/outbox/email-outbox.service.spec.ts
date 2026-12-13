import { HttpException } from '@nestjs/common';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { NotificationStatus } from '../../notification-log/domain/aviso';
import { NotificationLog } from '../../notification-log/entities/notification-log.entity';
import { NotificationLogRecorder } from '../../notification-log/notification-log.recorder';
import {
  EstadoDelCorreo,
  MotivoDeDescarte,
  TipoDeErrorDelCorreo,
} from './domain/email-outbox';
import {
  correoADto,
  EmailOutboxService,
  ESPERA_ENTRE_REENVIOS_MS,
  sePuedeReenviar,
} from './email-outbox.service';
import { EmailOutbox } from './entities/email-outbox.entity';

const AHORA = new Date('2026-11-28T15:00:00Z');
const MIN = 60_000;

function fila(extra: Partial<EmailOutbox> = {}): EmailOutbox {
  return Object.assign(new EmailOutbox(), {
    emailOutboxId: 'c1',
    distributorId: 'dist-a',
    type: 'ADMIN_NOTIFICATION',
    credential: false,
    recipientEmail: 'ana@dominio.com',
    recipientMasked: 'a***@dominio.com',
    recipientUserId: 'u1',
    subject: 'Asunto',
    html: '<p>secreto</p>',
    status: EstadoDelCorreo.FAILED,
    attempts: 8,
    maxAttempts: 8,
    nextAttemptAt: new Date('2026-11-28T14:00:00Z'),
    expiresAt: new Date('2026-11-29T15:00:00Z'),
    lastError: 'boom',
    lastErrorKind: TipoDeErrorDelCorreo.PROVIDER_DOWN,
    attemptLog: [],
    manualResends: 0,
    discardReason: null,
    resentAt: null,
    relatedOrderId: null,
    createdAt: new Date('2026-11-28T10:00:00Z'),
    sentAt: null,
    closedAt: new Date('2026-11-28T14:30:00Z'),
    ...extra,
  });
}

function armar(filaActual: EmailOutbox | null = fila()) {
  const qb = {
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    getManyAndCount: jest.fn().mockResolvedValue([[fila()], 1]),
  };
  const repo = {
    createQueryBuilder: jest.fn(() => qb),
    findOneBy: jest.fn().mockResolvedValue(filaActual),
  };
  const avisos = {
    find: jest.fn().mockResolvedValue([
      {
        notificationLogId: 'n1',
        createdAt: AHORA,
        channel: 'email',
        type: 'ADMIN_NOTIFICATION',
        recipientMasked: 'a***@dominio.com',
        subject: 'Asunto',
        status: 'failed',
        error: 'boom',
        relatedOrderId: null,
        distributorId: 'dist-a',
      },
    ]),
  };
  const manager = {
    findOne: jest.fn().mockResolvedValue(filaActual),
    update: jest.fn().mockResolvedValue(undefined),
    // La revalidación del destinatario: por omisión sigue activo, en la empresa y con el mismo correo.
    query: jest.fn().mockResolvedValue([{ email: 'ana@dominio.com' }]),
  };
  const dataSource = {
    transaction: jest.fn((fn: (m: EntityManager) => Promise<unknown>) =>
      fn(manager as unknown as EntityManager),
    ),
  };
  const registrarEn = jest.fn().mockResolvedValue(undefined);
  const service = new EmailOutboxService(
    repo as unknown as Repository<EmailOutbox>,
    avisos as unknown as Repository<NotificationLog>,
    dataSource as unknown as DataSource,
    { registrarEn } as unknown as NotificationLogRecorder,
  );
  return { service, qb, repo, avisos, manager, registrar: registrarEn };
}

async function codigo(promesa: Promise<unknown>): Promise<{
  status: number;
  code: string | undefined;
}> {
  try {
    await promesa;
  } catch (error) {
    const e = error as HttpException;
    const cuerpo = e.getResponse() as { code?: string };
    return { status: e.getStatus(), code: cuerpo.code };
  }
  throw new Error('Tenía que fallar');
}

describe('correoADto', () => {
  it('no expone el html ni el correo completo', () => {
    const dto = correoADto(fila(), AHORA);
    const json = JSON.stringify(dto);
    expect(json).not.toContain('secreto');
    expect(json).not.toContain('ana@dominio.com');
    expect(dto).toMatchObject({
      id: 'c1',
      typeLabel: 'Aviso al administrador',
      recipientMasked: 'a***@dominio.com',
      status: 'failed',
      nextAttemptAt: null,
      canResend: true,
    });
  });

  it('un pendiente muestra cuándo vuelve a intentarse', () => {
    const dto = correoADto(
      fila({ status: EstadoDelCorreo.PENDING, attempts: 2 }),
      AHORA,
    );
    expect(dto.nextAttemptAt).toEqual(new Date('2026-11-28T14:00:00Z'));
    expect(dto.canResend).toBe(false);
  });
});

describe('sePuedeReenviar', () => {
  it.each([
    [EstadoDelCorreo.FAILED, true],
    [EstadoDelCorreo.DISCARDED, true],
    [EstadoDelCorreo.PENDING, false],
    [EstadoDelCorreo.SENT, false],
  ])('estado %s → %s', (status, esperado) => {
    expect(sePuedeReenviar(fila({ status }), AHORA)).toBe(esperado);
  });

  it('una credencial vencida no; una vigente sí', () => {
    expect(
      sePuedeReenviar(
        fila({ credential: true, expiresAt: new Date(AHORA.getTime() - 1) }),
        AHORA,
      ),
    ).toBe(false);
    expect(
      sePuedeReenviar(
        fila({ credential: true, expiresAt: new Date(AHORA.getTime() + MIN) }),
        AHORA,
      ),
    ).toBe(true);
  });

  it('un correo común vencido sí se puede reenviar (renueva su vigencia)', () => {
    expect(
      sePuedeReenviar(
        fila({
          status: EstadoDelCorreo.DISCARDED,
          discardReason: MotivoDeDescarte.EXPIRED,
          expiresAt: new Date(AHORA.getTime() - 1),
        }),
        AHORA,
      ),
    ).toBe(true);
  });

  it('sin cuerpo (purgado) o reemplazado por otro, no', () => {
    expect(sePuedeReenviar(fila({ recipientEmail: null }), AHORA)).toBe(false);
    expect(
      sePuedeReenviar(
        fila({
          status: EstadoDelCorreo.DISCARDED,
          discardReason: MotivoDeDescarte.SUPERSEDED,
        }),
        AHORA,
      ),
    ).toBe(false);
  });
});

describe('EmailOutboxService', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(AHORA);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  describe('listar', () => {
    it('filtra siempre por la distribuidora y aplica los filtros y la paginación', async () => {
      const { service, qb } = armar();
      const r = await service.listar('dist-a', {
        status: EstadoDelCorreo.FAILED,
        type: 'WELCOME',
        orderId: 'o1',
        from: '2026-11-01',
        to: '2026-11-30',
        term: '50%_x',
        limit: 5,
        offset: 10,
      });
      expect(qb.andWhere).toHaveBeenCalledWith(
        'e.distributor_id = :distributorId',
        { distributorId: 'dist-a' },
      );
      expect(qb.andWhere).toHaveBeenCalledWith('e.status = :status', {
        status: 'failed',
      });
      expect(qb.andWhere).toHaveBeenCalledWith('e.type = :type', {
        type: 'WELCOME',
      });
      expect(qb.andWhere).toHaveBeenCalledWith(
        'e.related_order_id = :orderId',
        {
          orderId: 'o1',
        },
      );
      expect(qb.andWhere).toHaveBeenCalledWith(
        'e.created_at >= :desde',
        expect.anything(),
      );
      expect(qb.andWhere).toHaveBeenCalledWith(
        'e.created_at <= :hasta',
        expect.anything(),
      );
      // El comodín del usuario se escapa.
      expect(qb.andWhere).toHaveBeenCalledWith(
        '(e.recipient_masked ILIKE :term OR e.subject ILIKE :term)',
        { term: '%50\\%\\_x%' },
      );
      expect(qb.take).toHaveBeenCalledWith(5);
      expect(qb.skip).toHaveBeenCalledWith(10);
      expect(r).toMatchObject({ total: 1, limit: 5, offset: 10 });
      expect(r.data[0].id).toBe('c1');
    });

    it('por omisión, 20 por página desde el principio', async () => {
      const { service, qb } = armar();
      await service.listar('dist-a', {});
      expect(qb.take).toHaveBeenCalledWith(20);
      expect(qb.skip).toHaveBeenCalledWith(0);
    });
  });

  describe('detalle', () => {
    it('trae los intentos y las filas del registro, buscando por empresa', async () => {
      const { service, repo, avisos } = armar(
        fila({
          attemptLog: [
            {
              at: '2026-11-28T14:00:00Z',
              kind: TipoDeErrorDelCorreo.TIMEOUT,
              error: 'lento',
              ms: 10000,
            },
          ],
        }),
      );
      const r = await service.detalle('c1', 'dist-a');
      expect(repo.findOneBy).toHaveBeenCalledWith({
        emailOutboxId: 'c1',
        distributorId: 'dist-a',
      });
      expect(avisos.find).toHaveBeenCalledWith(
        expect.objectContaining({ where: { emailOutboxId: 'c1' } }),
      );
      expect(r.attemptLog).toEqual([
        {
          at: '2026-11-28T14:00:00Z',
          kind: 'timeout',
          error: 'lento',
          ms: 10000,
        },
      ]);
      expect(r.notifications).toHaveLength(1);
      expect(JSON.stringify(r)).not.toContain('secreto');
    });

    it('404 si no existe o es de otra empresa', async () => {
      const { service } = armar(null);
      expect(await codigo(service.detalle('c1', 'dist-b'))).toEqual({
        status: 404,
        code: 'EMAIL_OUTBOX_NOT_FOUND',
      });
    });
  });

  describe('reenviar', () => {
    it('vuelve a pending con intentos en cero, un reenvío más y turno ya', async () => {
      const { service, manager } = armar();
      const r = await service.reenviar('c1', 'dist-a', 'admin-1');
      expect(r).toEqual({ id: 'c1', status: 'pending' });
      expect(manager.findOne).toHaveBeenCalledWith(
        EmailOutbox,
        expect.objectContaining({
          where: { emailOutboxId: 'c1', distributorId: 'dist-a' },
          lock: { mode: 'pessimistic_write' },
        }),
      );
      expect(manager.update).toHaveBeenCalledWith(
        EmailOutbox,
        'c1',
        expect.objectContaining({
          status: 'pending',
          attempts: 0,
          manualResends: 1,
          nextAttemptAt: AHORA,
          lockedUntil: null,
          lockToken: null,
          closedAt: null,
          discardReason: null,
          resentBy: 'admin-1',
          resentAt: AHORA,
        }),
      );
    });

    it('un correo común renueva su vigencia (si no, saldría vencido otra vez)', async () => {
      const { service, manager } = armar(
        fila({
          status: EstadoDelCorreo.DISCARDED,
          discardReason: MotivoDeDescarte.EXPIRED,
          expiresAt: new Date(AHORA.getTime() - MIN),
        }),
      );
      await service.reenviar('c1', 'dist-a', 'admin-1');
      const cambios = (manager.update.mock.calls as unknown[][])[0][2] as {
        expiresAt: Date;
      };
      expect(cambios.expiresAt.getTime()).toBe(AHORA.getTime() + 48 * 60 * MIN);
    });

    it('404 si es de otra empresa o no existe', async () => {
      const { service, manager } = armar(null);
      expect(await codigo(service.reenviar('c1', 'dist-b', 'a'))).toEqual({
        status: 404,
        code: 'EMAIL_OUTBOX_NOT_FOUND',
      });
      expect(manager.update).not.toHaveBeenCalled();
    });

    it.each([EstadoDelCorreo.PENDING, EstadoDelCorreo.SENT])(
      '409 EMAIL_NOT_RESENDABLE si está %s',
      async (status) => {
        const { service, manager } = armar(fila({ status }));
        expect(await codigo(service.reenviar('c1', 'dist-a', 'a'))).toEqual({
          status: 409,
          code: 'EMAIL_NOT_RESENDABLE',
        });
        expect(manager.update).not.toHaveBeenCalled();
      },
    );

    it('409 EMAIL_NOT_RESENDABLE si el cuerpo ya se purgó', async () => {
      const { service } = armar(fila({ recipientEmail: null }));
      expect((await codigo(service.reenviar('c1', 'dist-a', 'a'))).code).toBe(
        'EMAIL_NOT_RESENDABLE',
      );
    });

    it('409 EMAIL_EXPIRED si el enlace de una credencial venció', async () => {
      const { service, manager } = armar(
        fila({
          type: 'PASSWORD_RESET',
          credential: true,
          status: EstadoDelCorreo.DISCARDED,
          discardReason: MotivoDeDescarte.EXPIRED,
          expiresAt: new Date(AHORA.getTime() - 1),
        }),
      );
      expect(await codigo(service.reenviar('c1', 'dist-a', 'a'))).toEqual({
        status: 409,
        code: 'EMAIL_EXPIRED',
      });
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('429 EMAIL_RESEND_COOLDOWN si se reenvió hace menos de 60 s; pasado el minuto, pasa', async () => {
      const reciente = fila({
        resentAt: new Date(AHORA.getTime() - ESPERA_ENTRE_REENVIOS_MS + 1000),
      });
      const a = armar(reciente);
      expect(await codigo(a.service.reenviar('c1', 'dist-a', 'x'))).toEqual({
        status: 429,
        code: 'EMAIL_RESEND_COOLDOWN',
      });
      expect(a.manager.update).not.toHaveBeenCalled();

      const vencida = fila({
        resentAt: new Date(AHORA.getTime() - ESPERA_ENTRE_REENVIOS_MS),
      });
      const b = armar(vencida);
      await b.service.reenviar('c1', 'dist-a', 'x');
      expect(b.manager.update).toHaveBeenCalled();
    });
  });

  describe('reenviar: se revalida al destinatario antes de reactivar un correo viejo', () => {
    it('vigente (activo, en la empresa, mismo correo): reenvía, y la consulta mira baja, bloqueo y pertenencia a ESA empresa', async () => {
      const { service, manager } = armar();
      await service.reenviar('c1', 'dist-a', 'admin-1');
      const [sql, params] = manager.query.mock.calls[0] as [string, unknown[]];
      expect(params).toEqual(['u1', 'dist-a', 'ana@dominio.com']);
      expect(sql).toContain('"blocked" = false');
      expect(sql).toContain('"deletedAt" IS NULL');
      expect(sql).toContain('"admin"');
      expect(sql).toContain('"delivery"');
      expect(sql).toContain('"customer_distributor"');
      expect(manager.update).toHaveBeenCalled();
    });

    it('409 EMAIL_RECIPIENT_CHANGED si la persona ya no está (baja, bloqueo o ya no es de la empresa)', async () => {
      const { service, manager } = armar();
      manager.query.mockResolvedValue([]);
      expect(await codigo(service.reenviar('c1', 'dist-a', 'a'))).toEqual({
        status: 409,
        code: 'EMAIL_RECIPIENT_CHANGED',
      });
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('409 EMAIL_RECIPIENT_CHANGED si cambió de correo, aunque siga activa', async () => {
      const { service, manager } = armar();
      manager.query.mockResolvedValue([{ email: 'otra@dominio.com' }]);
      expect((await codigo(service.reenviar('c1', 'dist-a', 'a'))).code).toBe(
        'EMAIL_RECIPIENT_CHANGED',
      );
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('la comparación del correo no distingue mayúsculas', async () => {
      const { service, manager } = armar();
      manager.query.mockResolvedValue([{ email: 'ANA@Dominio.com' }]);
      await service.reenviar('c1', 'dist-a', 'a');
      expect(manager.update).toHaveBeenCalled();
    });

    it('sin persona asociada pero con empresa, se busca por el correo en esa empresa', async () => {
      const { service, manager } = armar(fila({ recipientUserId: null }));
      manager.query.mockResolvedValue([]);
      expect((await codigo(service.reenviar('c1', 'dist-a', 'a'))).code).toBe(
        'EMAIL_RECIPIENT_CHANGED',
      );
      expect((manager.query.mock.calls[0] as [string, unknown[]])[1]).toEqual([
        null,
        'dist-a',
        'ana@dominio.com',
      ]);
    });

    it('un correo de la plataforma sin persona asociada no tiene empresa que revalidar', async () => {
      const { service, manager } = armar(
        fila({ recipientUserId: null, distributorId: null }),
      );
      // `bloquear` busca por empresa: el de plataforma no es alcanzable por la API de la empresa.
      await service.reenviar('c1', 'dist-a', 'a');
      expect(manager.query).not.toHaveBeenCalled();
    });

    it('un correo de más de 7 días no se reenvía (409) y el panel no ofrece reenviarlo', async () => {
      const viejo = fila({
        createdAt: new Date(AHORA.getTime() - 8 * 24 * 60 * MIN),
      });
      const { service, manager } = armar(viejo);
      expect(await codigo(service.reenviar('c1', 'dist-a', 'a'))).toEqual({
        status: 409,
        code: 'EMAIL_NOT_RESENDABLE',
      });
      expect(manager.update).not.toHaveBeenCalled();
      expect(sePuedeReenviar(viejo, AHORA)).toBe(false);
    });

    it('una credencial no renueva su vigencia al reenviarse', async () => {
      const vence = new Date(AHORA.getTime() + 5 * MIN);
      const { service, manager } = armar(
        fila({ type: 'PASSWORD_RESET', credential: true, expiresAt: vence }),
      );
      await service.reenviar('c1', 'dist-a', 'a');
      expect((manager.update.mock.calls as unknown[][])[0][2]).toMatchObject({
        expiresAt: vence,
      });
    });
  });

  describe('descartar', () => {
    it('cierra como discarded/manual con quién fue y deja la fila en el registro de avisos', async () => {
      const { service, manager, registrar } = armar();
      const r = await service.descartar('c1', 'dist-a', 'admin-1');
      expect(r).toEqual({ id: 'c1', status: 'discarded' });
      expect(manager.update).toHaveBeenCalledWith(
        EmailOutbox,
        'c1',
        expect.objectContaining({
          status: 'discarded',
          discardReason: 'manual',
          discardedBy: 'admin-1',
          lockedUntil: null,
        }),
      );
      expect(registrar).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({ emailOutboxId: 'c1' }),
        NotificationStatus.DISCARDED,
        expect.any(String),
      );
    });

    it('también descarta uno que todavía está pendiente', async () => {
      const { service, manager } = armar(
        fila({ status: EstadoDelCorreo.PENDING }),
      );
      await service.descartar('c1', 'dist-a', 'admin-1');
      expect(manager.update).toHaveBeenCalled();
    });

    it('409 EMAIL_ALREADY_SENT si ya salió', async () => {
      const { service, manager, registrar } = armar(
        fila({ status: EstadoDelCorreo.SENT }),
      );
      expect(await codigo(service.descartar('c1', 'dist-a', 'a'))).toEqual({
        status: 409,
        code: 'EMAIL_ALREADY_SENT',
      });
      expect(manager.update).not.toHaveBeenCalled();
      expect(registrar).not.toHaveBeenCalled();
    });

    it('409 EMAIL_SENDING si un trabajador lo tiene tomado: no se descarta a mitad del envío', async () => {
      const { service, manager, registrar } = armar(
        fila({
          status: EstadoDelCorreo.PENDING,
          lockToken: 'token-del-trabajador',
          lockedUntil: new Date(Date.now() + 60_000),
        }),
      );
      expect(await codigo(service.descartar('c1', 'dist-a', 'a'))).toEqual({
        status: 409,
        code: 'EMAIL_SENDING',
      });
      expect(manager.update).not.toHaveBeenCalled();
      expect(registrar).not.toHaveBeenCalled();
    });

    it('con la toma vencida (el trabajador se cayó) sí se descarta', async () => {
      const { service, manager } = armar(
        fila({
          status: EstadoDelCorreo.PENDING,
          lockToken: 'token-viejo',
          lockedUntil: new Date(Date.now() - 1_000),
        }),
      );
      await service.descartar('c1', 'dist-a', 'a');
      expect(manager.update).toHaveBeenCalled();
    });

    it('repetirlo sobre uno ya descartado no cambia nada ni registra de nuevo', async () => {
      const { service, manager, registrar } = armar(
        fila({ status: EstadoDelCorreo.DISCARDED }),
      );
      const r = await service.descartar('c1', 'dist-a', 'a');
      expect(r.status).toBe('discarded');
      expect(manager.update).not.toHaveBeenCalled();
      expect(registrar).not.toHaveBeenCalled();
    });

    it('404 si es de otra empresa', async () => {
      const { service } = armar(null);
      expect(
        (await codigo(service.descartar('c1', 'dist-b', 'a'))).status,
      ).toBe(404);
    });
  });
});
