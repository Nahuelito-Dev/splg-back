import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { STATUS_CODES } from 'http';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { CODIGOS_DE_ERROR, conCodigo } from '../../common/errors/con-codigo';
import {
  finDelDiaArgentino,
  inicioDelDiaArgentino,
} from '../../common/utils/dias-argentina';
import {
  NotificationChannel,
  NotificationStatus,
} from '../../notification-log/domain/aviso';
import { NotificationLogRecorder } from '../../notification-log/notification-log.recorder';
import { avisoADto } from '../../notification-log/notification-log.service';
import { NotificationLog } from '../../notification-log/entities/notification-log.entity';
import { definicionDeCorreo, etiquetaDeCorreo } from '../catalogo-de-correos';
import {
  DescarteDeCorreoDto,
  EmailOutboxDetailDto,
  EmailOutboxItemDto,
  EmailOutboxPageDto,
  QueryEmailOutboxDto,
  ReenvioDeCorreoDto,
} from './dto/email-outbox.dto';
import { EstadoDelCorreo, MotivoDeDescarte } from './domain/email-outbox';
import { EmailOutbox } from './entities/email-outbox.entity';

/**
 * Un correo más viejo que esto no se reenvía: el aviso ya no sirve y reactivar
 * contenido viejo es un riesgo (la persona pudo cambiar de empresa o de correo).
 */
export const EDAD_MAXIMA_PARA_REENVIAR_MS = 7 * 24 * 60 * 60_000;

/** Espera mínima entre dos reenvíos manuales del mismo correo. */
export const ESPERA_ENTRE_REENVIOS_MS = 60_000;

/** Si el panel puede ofrecer «Reenviar»: lo mismo que valida `reenviar`. */
export function sePuedeReenviar(fila: EmailOutbox, ahora: Date): boolean {
  if (
    fila.status !== EstadoDelCorreo.FAILED &&
    fila.status !== EstadoDelCorreo.DISCARDED
  ) {
    return false;
  }
  if (!definicionDeCorreo(fila.type).reenviable) return false;
  if (!fila.recipientEmail) return false;
  if (fila.credential && fila.expiresAt && fila.expiresAt <= ahora) {
    return false;
  }
  if (
    ahora.getTime() - fila.createdAt.getTime() >
    EDAD_MAXIMA_PARA_REENVIAR_MS
  ) {
    return false;
  }
  return fila.discardReason !== MotivoDeDescarte.SUPERSEDED;
}

export function correoADto(
  fila: EmailOutbox,
  ahora: Date = new Date(),
): EmailOutboxItemDto {
  const dto = new EmailOutboxItemDto();
  dto.id = fila.emailOutboxId;
  dto.type = fila.type;
  dto.typeLabel = etiquetaDeCorreo(fila.type);
  dto.recipientMasked = fila.recipientMasked;
  dto.subject = fila.subject;
  dto.status = fila.status;
  dto.attempts = fila.attempts;
  dto.maxAttempts = fila.maxAttempts;
  dto.nextAttemptAt =
    fila.status === EstadoDelCorreo.PENDING ? fila.nextAttemptAt : null;
  dto.lastError = fila.lastError;
  dto.lastErrorKind = fila.lastErrorKind;
  dto.createdAt = fila.createdAt;
  dto.sentAt = fila.sentAt;
  dto.closedAt = fila.closedAt;
  dto.discardReason = fila.discardReason;
  dto.orderId = fila.relatedOrderId;
  dto.canResend = sePuedeReenviar(fila, ahora);
  return dto;
}

function noExiste(): NotFoundException {
  return conCodigo(
    NotFoundException,
    404,
    'Correo no encontrado',
    CODIGOS_DE_ERROR.EMAIL_OUTBOX_NOT_FOUND,
  );
}

/**
 * La cola de correos vista desde el panel de la distribuidora: lista, detalle,
 * reenvío y descarte. Siempre dentro de una empresa (un correo de otra empresa
 * es 404). Nunca devuelve el HTML ni el correo completo del destinatario.
 */
@Injectable()
export class EmailOutboxService {
  constructor(
    @InjectRepository(EmailOutbox)
    private readonly repo: Repository<EmailOutbox>,
    @InjectRepository(NotificationLog)
    private readonly avisos: Repository<NotificationLog>,
    private readonly dataSource: DataSource,
    private readonly registro: NotificationLogRecorder,
  ) {}

  async listar(
    distributorId: string,
    q: QueryEmailOutboxDto,
  ): Promise<EmailOutboxPageDto> {
    const limit = q.limit ?? 20;
    const offset = q.offset ?? 0;
    const consulta = this.repo.createQueryBuilder('e');
    consulta.andWhere('e.distributor_id = :distributorId', { distributorId });
    if (q.status) consulta.andWhere('e.status = :status', { status: q.status });
    if (q.type) consulta.andWhere('e.type = :type', { type: q.type });
    if (q.orderId) {
      consulta.andWhere('e.related_order_id = :orderId', {
        orderId: q.orderId,
      });
    }
    const desde = q.from ? inicioDelDiaArgentino(q.from) : null;
    if (desde) consulta.andWhere('e.created_at >= :desde', { desde });
    const hasta = q.to ? finDelDiaArgentino(q.to) : null;
    if (hasta) consulta.andWhere('e.created_at <= :hasta', { hasta });
    const term = q.term?.trim();
    if (term) {
      consulta.andWhere(
        '(e.recipient_masked ILIKE :term OR e.subject ILIKE :term)',
        { term: `%${term.replace(/[%_\\]/g, '\\$&')}%` },
      );
    }
    const [filas, total] = await consulta
      .orderBy('e.created_at', 'DESC')
      .addOrderBy('e.email_outbox_id', 'DESC')
      .take(limit)
      .skip(offset)
      .getManyAndCount();
    const ahora = new Date();
    return {
      data: filas.map((f) => correoADto(f, ahora)),
      total,
      limit,
      offset,
    };
  }

  async detalle(
    id: string,
    distributorId: string,
  ): Promise<EmailOutboxDetailDto> {
    const fila = await this.repo.findOneBy({
      emailOutboxId: id,
      distributorId,
    });
    if (!fila) throw noExiste();
    const notificaciones = await this.avisos.find({
      where: { emailOutboxId: id },
      order: { createdAt: 'DESC', notificationLogId: 'DESC' },
      take: 50,
    });
    const dto = Object.assign(new EmailOutboxDetailDto(), correoADto(fila));
    dto.expiresAt = fila.expiresAt;
    dto.manualResends = fila.manualResends;
    dto.attemptLog = (fila.attemptLog ?? []).map((i) => ({
      at: i.at,
      kind: i.kind,
      error: i.error,
      ms: i.ms,
    }));
    dto.notifications = notificaciones.map(avisoADto);
    return dto;
  }

  /**
   * Vuelve a la cola un correo fallido o descartado: intentos en cero, otro
   * reenvío manual (cambia la clave de idempotencia hacia el proveedor) y
   * turno ya. Con el correo bloqueado en la fila (`FOR UPDATE`), dos reenvíos a
   * la vez no pasan los dos.
   */
  async reenviar(
    id: string,
    distributorId: string,
    actorUserId: string,
  ): Promise<ReenvioDeCorreoDto> {
    await this.dataSource.transaction(async (manager) => {
      const fila = await this.bloquear(manager, id, distributorId);
      const ahora = new Date();
      if (!sePuedeReenviarPorEstado(fila)) {
        throw conCodigo(
          ConflictException,
          409,
          fila.status === EstadoDelCorreo.PENDING
            ? 'El correo todavía está en la cola: no hace falta reenviarlo'
            : fila.status === EstadoDelCorreo.SENT
              ? 'El correo ya salió'
              : 'Este correo no se puede reenviar',
          CODIGOS_DE_ERROR.EMAIL_NOT_RESENDABLE,
        );
      }
      if (
        ahora.getTime() - fila.createdAt.getTime() >
        EDAD_MAXIMA_PARA_REENVIAR_MS
      ) {
        throw conCodigo(
          ConflictException,
          409,
          'El correo es demasiado viejo para reenviarlo',
          CODIGOS_DE_ERROR.EMAIL_NOT_RESENDABLE,
        );
      }
      if (fila.credential && fila.expiresAt && fila.expiresAt <= ahora) {
        throw conCodigo(
          ConflictException,
          409,
          'El enlace del correo venció: el cliente tiene que pedirlo de nuevo',
          CODIGOS_DE_ERROR.EMAIL_EXPIRED,
        );
      }
      if (
        fila.resentAt &&
        ahora.getTime() - fila.resentAt.getTime() < ESPERA_ENTRE_REENVIOS_MS
      ) {
        throw new HttpException(
          {
            statusCode: HttpStatus.TOO_MANY_REQUESTS,
            message: 'Ya se reenvió hace instantes: esperá un minuto',
            error: STATUS_CODES[HttpStatus.TOO_MANY_REQUESTS],
            code: CODIGOS_DE_ERROR.EMAIL_RESEND_COOLDOWN,
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      await this.revalidarDestinatario(manager, fila);
      // Un correo común que venció renueva su vigencia: si no, saldría descartado otra vez.
      // Uno con credencial no renueva nada: o está dentro de su vigencia o no se reenvía.
      const vigenciaNueva = fila.credential
        ? (fila.expiresAt ??
          new Date(ahora.getTime() + definicionDeCorreo(fila.type).vigenciaMs))
        : new Date(ahora.getTime() + definicionDeCorreo(fila.type).vigenciaMs);
      await manager.update(EmailOutbox, id, {
        status: EstadoDelCorreo.PENDING,
        attempts: 0,
        manualResends: fila.manualResends + 1,
        nextAttemptAt: ahora,
        lockedUntil: null,
        lockToken: null,
        closedAt: null,
        discardReason: null,
        discardedBy: null,
        resentBy: actorUserId,
        resentAt: ahora,
        expiresAt: vigenciaNueva,
      });
    });
    return { id, status: EstadoDelCorreo.PENDING };
  }

  /** Descarta un correo que no salió (o que sigue esperando). Uno que ya salió no se descarta. */
  async descartar(
    id: string,
    distributorId: string,
    actorUserId: string,
  ): Promise<DescarteDeCorreoDto> {
    await this.dataSource.transaction(async (manager) => {
      const actual = await this.bloquear(manager, id, distributorId);
      if (actual.status === EstadoDelCorreo.SENT) {
        throw conCodigo(
          ConflictException,
          409,
          'El correo ya salió: no se puede descartar',
          CODIGOS_DE_ERROR.EMAIL_ALREADY_SENT,
        );
      }
      if (actual.status === EstadoDelCorreo.DISCARDED) return;
      if (
        actual.lockToken &&
        actual.lockedUntil &&
        actual.lockedUntil.getTime() > Date.now()
      ) {
        throw conCodigo(
          ConflictException,
          409,
          'El correo se está enviando en este momento: probá de nuevo en unos minutos',
          CODIGOS_DE_ERROR.EMAIL_SENDING,
        );
      }
      await manager.update(EmailOutbox, id, {
        status: EstadoDelCorreo.DISCARDED,
        discardReason: MotivoDeDescarte.MANUAL,
        discardedBy: actorUserId,
        closedAt: new Date(),
        lockedUntil: null,
        lockToken: null,
      });
      // El cierre y su fila en el registro de avisos quedan juntos o no queda ninguno.
      await this.registro.registrarEn(
        manager,
        {
          channel: NotificationChannel.EMAIL,
          destino: actual.recipientEmail ?? '',
          titulo: actual.subject,
          contexto: {
            type: actual.type,
            distributorId: actual.distributorId,
            recipientUserId: actual.recipientUserId,
            orderId: actual.relatedOrderId,
          },
          emailOutboxId: actual.emailOutboxId,
        },
        NotificationStatus.DISCARDED,
        'Descartado a mano',
      );
    });
    return { id, status: EstadoDelCorreo.DISCARDED };
  }

  /**
   * Antes de reactivar un correo viejo se vuelve a mirar a quién va: la persona
   * tiene que seguir activa (sin baja ni bloqueo), en esa empresa y con el mismo
   * correo. Si no, 409 `EMAIL_RECIPIENT_CHANGED`: no se manda contenido de la
   * empresa a alguien que ya no es de ella.
   */
  private async revalidarDestinatario(
    manager: EntityManager,
    fila: EmailOutbox,
  ): Promise<void> {
    if (!fila.recipientEmail) return;
    // Los correos de la plataforma sin persona asociada no tienen empresa que revalidar.
    if (!fila.recipientUserId && !fila.distributorId) return;
    const filas: Array<{ email: string | null }> = await manager.query(
      `SELECT u."email" FROM "user" u
       WHERE ($1::uuid IS NOT NULL AND u."user_id" = $1::uuid OR $1::uuid IS NULL AND lower(u."email") = lower($3))
         AND u."blocked" = false AND u."deletedAt" IS NULL
         AND ($2::uuid IS NULL
           OR EXISTS (SELECT 1 FROM "admin" a WHERE a."user_id" = u."user_id" AND a."distributor_id" = $2::uuid)
           OR EXISTS (SELECT 1 FROM "delivery" d WHERE d."user_id" = u."user_id" AND d."distributor_id" = $2::uuid AND d."deletedAt" IS NULL)
           OR EXISTS (SELECT 1 FROM "customer_distributor" c WHERE c."user_id" = u."user_id" AND c."distributor_id" = $2::uuid AND c."removed_at" IS NULL))
       LIMIT 1`,
      [fila.recipientUserId, fila.distributorId, fila.recipientEmail],
    );
    const vigente =
      filas.length > 0 &&
      filas[0].email?.trim().toLowerCase() ===
        fila.recipientEmail.trim().toLowerCase();
    if (!vigente) {
      throw conCodigo(
        ConflictException,
        409,
        'El destinatario ya no es el mismo (cambió de correo, de empresa o está dado de baja): no se reenvía',
        CODIGOS_DE_ERROR.EMAIL_RECIPIENT_CHANGED,
      );
    }
  }

  private async bloquear(
    manager: EntityManager,
    id: string,
    distributorId: string,
  ): Promise<EmailOutbox> {
    const fila = await manager.findOne(EmailOutbox, {
      where: { emailOutboxId: id, distributorId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!fila) throw noExiste();
    return fila;
  }
}

/** Las condiciones de estado y de tipo del reenvío (la vigencia y la espera se miran aparte). */
function sePuedeReenviarPorEstado(fila: EmailOutbox): boolean {
  return (
    (fila.status === EstadoDelCorreo.FAILED ||
      fila.status === EstadoDelCorreo.DISCARDED) &&
    definicionDeCorreo(fila.type).reenviable &&
    fila.recipientEmail !== null &&
    fila.discardReason !== MotivoDeDescarte.SUPERSEDED
  );
}
