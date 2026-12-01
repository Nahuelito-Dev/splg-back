import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { errorCode, errorMessage } from '../../common/errors/error-message';
import {
  NotificationChannel,
  NotificationStatus,
  recortarError,
} from '../../notification-log/domain/aviso';
import { NotificationLogRecorder } from '../../notification-log/notification-log.recorder';
import { ProcessName } from '../../process-run/domain/process-catalog';
import { RedisService } from '../../redis/redis.service';
import { registrarErrorAtrapado } from '../../process-run/process-run.context';
import { ConRegistro } from '../../process-run/process-run.recorder';
import { CODIGO_DE_PLANTILLA_INVALIDA, EmailService } from '../email.service';
import { CODIGO_YA_ACEPTADO } from '../infrastructure/clasificar-error-de-resend';
import {
  EmailTransportPort,
  ErrorDeTransporte,
  MensajeDeCorreo,
} from '../ports/email-transport.port';
import {
  IntentoDeEnvio,
  MAX_INTENTOS_GUARDADOS,
  MotivoDeDescarte,
  TipoDeErrorDelCorreo,
} from './domain/email-outbox';
import { EmailOutbox } from './entities/email-outbox.entity';
import { decidirTrasFallo } from './politica';
import { RitmoDeEnvio } from './ritmo';

export interface ResultadoDelEnvio {
  sent: number;
  retried: number;
  failedFinal: number;
  discarded: number;
}

/** Cuántos correos toma el trabajador por tic. */
export const LOTE_DE_CORREOS = 20;
/** Cuánto dura la toma de un correo: más que el plazo del envío, así nadie lo pisa. */
export const TOMA_MS = 2 * 60_000;
/** El turno de envío que comparten todas las instancias (tope por segundo de la cuenta). */
export const CLAVE_DEL_RITMO = 'email:ritmo:envio';
const ERROR_DE_CREDENCIAL = 'No se pudo enviar el correo';
const ERRORES_DE_FIREBASE_PERMANENTES: ReadonlySet<string> = new Set([
  'auth/user-not-found',
  'auth/email-not-found',
  'auth/invalid-email',
  CODIGO_DE_PLANTILLA_INVALIDA,
]);

/**
 * El trabajador de la cola de correos. Cada 10 segundos toma un lote de
 * `email_outbox` (`FOR UPDATE SKIP LOCKED`: con varias instancias no se pisan)
 * y manda los correos DE A UNO, a un ritmo que respeta el tope del proveedor
 * (`EMAIL_SEND_RATE_PER_SECOND`). La clave de idempotencia hacia Resend es
 * `<id>:<reenvíos manuales>`: si el proceso se cae después de que Resend aceptó
 * y antes de marcar la fila, el reintento no manda otro correo.
 *
 * Un correo sale `sent`, vuelve a `pending` con una espera (ver `politica.ts`),
 * o se cierra `failed` / `discarded`. El resultado final queda en
 * `notification_log`, enlazado a la fila.
 */
@Injectable()
export class EmailOutboxWorker {
  private readonly logger = new Logger(EmailOutboxWorker.name);
  private readonly ritmo: RitmoDeEnvio;
  /** Un solo lote a la vez por instancia: si el anterior sigue, el tic se saltea. */
  private ocupado = false;

  constructor(
    @InjectRepository(EmailOutbox)
    private readonly repo: Repository<EmailOutbox>,
    private readonly transporte: EmailTransportPort,
    private readonly emailService: EmailService,
    private readonly registro: NotificationLogRecorder,
    config: ConfigService,
    redis: RedisService,
  ) {
    this.ritmo = new RitmoDeEnvio(
      Number(config.get<number>('EMAIL_SEND_RATE_PER_SECOND') ?? 2),
      Date.now,
      undefined,
      (ms) => redis.reservarTurno(CLAVE_DEL_RITMO, ms),
    );
  }

  @Cron('*/10 * * * * *')
  @ConRegistro(ProcessName.EMAIL_OUTBOX_PROCESS)
  async procesarPendientes(): Promise<ResultadoDelEnvio> {
    return this.correr();
  }

  /** Intenta ya un correo que acaba de encolarse (lo urgente), sin esperar el tic. */
  async intentarYa(id: string): Promise<ResultadoDelEnvio> {
    return this.correr(id);
  }

  private async correr(soloId?: string): Promise<ResultadoDelEnvio> {
    const resumen: ResultadoDelEnvio = {
      sent: 0,
      retried: 0,
      failedFinal: 0,
      discarded: 0,
    };
    if (this.ocupado) return resumen;
    this.ocupado = true;
    try {
      const { filas, token } = await this.tomarLote(soloId);
      for (const fila of filas) {
        try {
          // Se renueva la toma de todo lo propio ANTES de cada envío: un lote lento
          // no deja vencer las filas que esperan su turno. Si la toma de ésta se
          // perdió (otra instancia la retomó), no se manda.
          const propias = await this.renovarToma(token);
          if (!propias.has(fila.emailOutboxId)) continue;
          await this.procesar(fila, resumen);
        } catch (error) {
          // Una falla propia (la base) no frena al resto: la toma vence y se reintenta.
          registrarErrorAtrapado(error);
          this.logger.error(
            `No se pudo procesar el correo ${fila.emailOutboxId}: ${errorMessage(error)}`,
          );
        }
      }
    } finally {
      this.ocupado = false;
    }
    return resumen;
  }

  /** Cuántos correos conviene tomar: los que alcanzan a salir en la mitad de la toma al ritmo configurado. */
  tamanoDelLote(): number {
    const intervalo = Math.max(this.ritmo.intervalo, 1);
    return Math.max(
      1,
      Math.min(LOTE_DE_CORREOS, Math.floor(TOMA_MS / 2 / intervalo)),
    );
  }

  /**
   * Toma los correos pendientes cuyo turno llegó y que nadie tiene tomados, y
   * les suma el intento: `UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED)`.
   * Cada toma lleva un token propio: sólo quien lo tiene renueva y cierra la fila.
   */
  async tomarLote(
    soloId?: string,
  ): Promise<{ filas: EmailOutbox[]; token: string }> {
    const token = randomUUID();
    const parametros: unknown[] = [this.tamanoDelLote(), TOMA_MS, token];
    let filtroDeId = '';
    if (soloId) {
      parametros.push(soloId);
      filtroDeId = `AND "email_outbox_id" = $4::uuid`;
    }
    const devueltas: unknown = await this.repo.query(
      `UPDATE "email_outbox"
         SET "locked_until" = now() + ($2::int * interval '1 millisecond'),
             "lock_token" = $3::uuid,
             "attempts" = "attempts" + 1,
             "updated_at" = now()
       WHERE "email_outbox_id" IN (
         SELECT "email_outbox_id" FROM "email_outbox"
         WHERE "status" = 'pending'
           AND "next_attempt_at" <= now()
           AND ("locked_until" IS NULL OR "locked_until" < now())
           ${filtroDeId}
         ORDER BY "priority", "next_attempt_at"
         LIMIT $1
         FOR UPDATE SKIP LOCKED)
       RETURNING "email_outbox_id"`,
      parametros,
    );
    // Un UPDATE … RETURNING de TypeORM trae [filas, cantidad].
    const lista = (
      Array.isArray((devueltas as unknown[])[0])
        ? (devueltas as unknown[])[0]
        : devueltas
    ) as Array<{ email_outbox_id: string }>;
    if (lista.length === 0) return { filas: [], token };
    const filas = await this.repo.findBy({
      emailOutboxId: In(lista.map((f) => f.email_outbox_id)),
      lockToken: token,
    });
    return {
      filas: filas.sort(
        (a, b) =>
          a.priority - b.priority ||
          a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime(),
      ),
      token,
    };
  }

  /** Alarga la toma de todo lo que lleva este token; devuelve los ids que siguen siendo propios. */
  private async renovarToma(token: string): Promise<Set<string>> {
    const devueltas: unknown[] = await this.repo.query(
      `UPDATE "email_outbox" SET "locked_until" = now() + ($2::int * interval '1 millisecond')
       WHERE "lock_token" = $1::uuid AND "status" = 'pending'
       RETURNING "email_outbox_id"`,
      [token, TOMA_MS],
    );
    const lista = (
      Array.isArray(devueltas[0]) ? devueltas[0] : devueltas
    ) as Array<{ email_outbox_id: string }>;
    return new Set(lista.map((f) => f.email_outbox_id));
  }

  /** Alarga la toma de UNA fila sólo si sigue pendiente y con el token propio. */
  private async confirmarToma(fila: EmailOutbox): Promise<boolean> {
    if (!fila.lockToken) return false;
    const devueltas: unknown[] = await this.repo.query(
      `UPDATE "email_outbox" SET "locked_until" = now() + ($3::int * interval '1 millisecond')
       WHERE "email_outbox_id" = $1::uuid AND "lock_token" = $2::uuid AND "status" = 'pending'
       RETURNING "email_outbox_id"`,
      [fila.emailOutboxId, fila.lockToken, TOMA_MS],
    );
    const lista = (
      Array.isArray(devueltas[0]) ? devueltas[0] : devueltas
    ) as unknown[];
    return lista.length > 0;
  }

  private async procesar(
    fila: EmailOutbox,
    resumen: ResultadoDelEnvio,
  ): Promise<void> {
    const ahora = new Date();
    if (fila.expiresAt && fila.expiresAt.getTime() <= ahora.getTime()) {
      await this.descartar(fila, MotivoDeDescarte.EXPIRED, resumen);
      return;
    }
    if (fila.attempts > fila.maxAttempts) {
      // La toma anterior se cayó en el último intento: no queda ninguno por hacer.
      await this.cerrarFallido(
        fila,
        TipoDeErrorDelCorreo.UNKNOWN,
        'Se agotaron los intentos',
        resumen,
      );
      return;
    }

    const inicio = Date.now();
    let mensaje: MensajeDeCorreo;
    try {
      mensaje = await this.armar(fila);
    } catch (error) {
      await this.alFallar(fila, this.clasificarArmado(error), inicio, resumen);
      return;
    }

    try {
      await this.ritmo.esperarTurno();
      // El armado y la espera del turno pueden durar más que la toma: justo antes
      // de mandar se confirma (y se alarga) que la fila sigue siendo de esta toma.
      // Si otra instancia la retomó o la descartaron a mano, no sale.
      if (!(await this.confirmarToma(fila))) return;
      const { providerId } = await this.transporte.entregar(mensaje, {
        idempotencyKey: this.claveDeIdempotencia(fila),
      });
      await this.cerrarEnviado(fila, providerId, inicio, resumen);
    } catch (error) {
      const fallo =
        error instanceof ErrorDeTransporte
          ? error
          : new ErrorDeTransporte(
              TipoDeErrorDelCorreo.UNKNOWN,
              errorMessage(error),
            );
      if (fallo.code === CODIGO_YA_ACEPTADO) {
        // Resend ya aceptó este envío con esta clave (el enlace regenerado es otro):
        // no se manda de nuevo, se cierra como enviado.
        await this.cerrarEnviado(fila, null, inicio, resumen);
        return;
      }
      await this.alFallar(fila, fallo, inicio, resumen);
    }
  }

  /**
   * Hacia Resend la clave es la de la fila y el reenvío manual, también para las
   * credenciales: si Resend aceptó y el proceso cayó antes de cerrar la fila, el
   * reintento (con otro enlace) no puede salir con otra clave y duplicar el
   * correo. Un reintento con otro contenido recibe `invalid_idempotent_request`
   * (ver `procesar`): quiere decir que ya se aceptó.
   */
  private claveDeIdempotencia(fila: EmailOutbox): string {
    return `${fila.emailOutboxId}:${fila.manualResends}`;
  }

  private async armar(fila: EmailOutbox): Promise<MensajeDeCorreo> {
    if (!fila.recipientEmail) {
      throw new Error('El correo ya no tiene destinatario (cuerpo purgado)');
    }
    if (fila.credential) {
      const correo = await this.emailService.contenidoConCredencial(
        fila.template ?? '',
        fila.recipientEmail,
        fila.params ?? {},
      );
      return {
        to: fila.recipientEmail,
        subject: correo.asunto || fila.subject,
        html: correo.html,
        text: correo.text,
      };
    }
    if (!fila.html) throw new Error('El correo no tiene contenido');
    return {
      to: fila.recipientEmail,
      subject: fila.subject,
      html: fila.html,
      ...(fila.text !== null ? { text: fila.text } : {}),
    };
  }

  /** Un usuario que ya no existe en Firebase no se arregla reintentando; una caída de Firebase sí. */
  private clasificarArmado(error: unknown): ErrorDeTransporte {
    const permanente = ERRORES_DE_FIREBASE_PERMANENTES.has(
      errorCode(error) ?? '',
    );
    return new ErrorDeTransporte(
      permanente || !(error instanceof Error)
        ? TipoDeErrorDelCorreo.RENDER
        : TipoDeErrorDelCorreo.UNKNOWN,
      errorMessage(error),
    );
  }

  private async alFallar(
    fila: EmailOutbox,
    fallo: ErrorDeTransporte,
    inicio: number,
    resumen: ResultadoDelEnvio,
  ): Promise<void> {
    if (fallo.code === 'not_configured') {
      await this.descartar(
        fila,
        MotivoDeDescarte.NOT_CONFIGURED,
        resumen,
        fallo.message,
      );
      return;
    }
    const ahora = new Date();
    const mensaje = this.mensajeDelError(fila, fallo);
    const decision = decidirTrasFallo({
      kind: fallo.kind,
      intentos: fila.attempts,
      maxIntentos: fila.maxAttempts,
      expiraEn: fila.expiresAt,
      ahora,
    });
    const intento = this.intento(fallo.kind, mensaje, inicio);

    if (decision.accion === 'descartar') {
      await this.descartar(
        fila,
        decision.motivo,
        resumen,
        mensaje,
        intento,
        fallo.kind,
      );
      return;
    }
    if (decision.accion === 'fallar') {
      await this.cerrarFallido(fila, fallo.kind, mensaje, resumen, intento);
      return;
    }
    const reintentado = await this.cerrar(
      fila,
      `UPDATE "email_outbox"
         SET "attempts" = $2, "next_attempt_at" = $3, "locked_until" = NULL, "lock_token" = NULL,
             "last_error" = $4, "last_error_kind" = $5, "attempt_log" = $6::jsonb,
             "updated_at" = now()
       WHERE "email_outbox_id" = $1 AND "status" = 'pending' AND "lock_token" = $7::uuid
       RETURNING "email_outbox_id"`,
      [
        fila.emailOutboxId,
        decision.cuenta ? fila.attempts : Math.max(0, fila.attempts - 1),
        new Date(ahora.getTime() + decision.esperaMs),
        mensaje,
        fallo.kind,
        JSON.stringify(this.conIntento(fila, intento)),
        fila.lockToken,
      ],
    );
    if (reintentado) resumen.retried++;
  }

  private async cerrarEnviado(
    fila: EmailOutbox,
    providerId: string | null,
    inicio: number,
    resumen: ResultadoDelEnvio,
  ): Promise<void> {
    const intento = this.intento('ok', null, inicio);
    const cerrado = await this.cerrar(
      fila,
      `UPDATE "email_outbox"
         SET "status" = 'sent', "sent_at" = now(), "closed_at" = now(), "locked_until" = NULL, "lock_token" = NULL,
             "provider_message_id" = $2, "last_error" = NULL, "last_error_kind" = NULL,
             "attempt_log" = $3::jsonb, "updated_at" = now()
       WHERE "email_outbox_id" = $1 AND "status" = 'pending' AND "lock_token" = $4::uuid
       RETURNING "email_outbox_id"`,
      [
        fila.emailOutboxId,
        providerId?.slice(0, 100) ?? null,
        JSON.stringify(this.conIntento(fila, intento)),
        fila.lockToken,
      ],
      NotificationStatus.SENT,
      null,
      async (m) => {
        if (fila.adminNotificationId) {
          await m.query(
            `UPDATE "admin_notification" SET "emailed_at" = now() WHERE "notification_id" = $1 AND "emailed_at" IS NULL`,
            [fila.adminNotificationId],
          );
        }
      },
    );
    if (cerrado) resumen.sent++;
  }

  private async cerrarFallido(
    fila: EmailOutbox,
    kind: TipoDeErrorDelCorreo,
    mensaje: string,
    resumen: ResultadoDelEnvio,
    intento?: IntentoDeEnvio,
  ): Promise<void> {
    const cerrado = await this.cerrar(
      fila,
      `UPDATE "email_outbox"
         SET "status" = 'failed', "closed_at" = now(), "locked_until" = NULL, "lock_token" = NULL,
             "last_error" = $2, "last_error_kind" = $3, "attempt_log" = $4::jsonb,
             "updated_at" = now()
       WHERE "email_outbox_id" = $1 AND "status" = 'pending' AND "lock_token" = $5::uuid
       RETURNING "email_outbox_id"`,
      [
        fila.emailOutboxId,
        mensaje,
        kind,
        JSON.stringify(
          intento ? this.conIntento(fila, intento) : fila.attemptLog,
        ),
        fila.lockToken,
      ],
      NotificationStatus.FAILED,
      mensaje,
    );
    if (cerrado) resumen.failedFinal++;
  }

  private async descartar(
    fila: EmailOutbox,
    motivo: MotivoDeDescarte,
    resumen: ResultadoDelEnvio,
    detalle?: string,
    intento?: IntentoDeEnvio,
    kind: TipoDeErrorDelCorreo | null = null,
  ): Promise<void> {
    const texto =
      motivo === MotivoDeDescarte.EXPIRED
        ? 'Venció antes de poder enviarse'
        : (detalle ?? 'Descartado');
    const cerrado = await this.cerrar(
      fila,
      `UPDATE "email_outbox"
         SET "status" = 'discarded', "discard_reason" = $2, "closed_at" = now(), "locked_until" = NULL, "lock_token" = NULL,
             "last_error" = COALESCE($3, "last_error"), "last_error_kind" = COALESCE($4, "last_error_kind"),
             "attempt_log" = $5::jsonb, "updated_at" = now()
       WHERE "email_outbox_id" = $1 AND "status" = 'pending' AND "lock_token" = $6::uuid
       RETURNING "email_outbox_id"`,
      [
        fila.emailOutboxId,
        motivo,
        detalle ? recortarError(detalle) : null,
        kind,
        JSON.stringify(
          intento ? this.conIntento(fila, intento) : fila.attemptLog,
        ),
        fila.lockToken,
      ],
      motivo === MotivoDeDescarte.NOT_CONFIGURED
        ? NotificationStatus.SKIPPED
        : NotificationStatus.DISCARDED,
      recortarError(texto),
    );
    if (cerrado) resumen.discarded++;
  }

  /**
   * Cierra la fila (o la deja para otro intento) y, si es un resultado final,
   * escribe su fila en `notification_log` en la MISMA transacción: o quedan las
   * dos o ninguna (si falla, la toma vence y el reintento usa la misma clave de
   * idempotencia). `false` si la fila ya no era de este trabajador.
   */
  private cerrar(
    fila: EmailOutbox,
    sql: string,
    parametros: unknown[],
    estado?: NotificationStatus,
    error?: string | null,
    adicional?: (manager: EntityManager) => Promise<void>,
  ): Promise<boolean> {
    return this.repo.manager.transaction(async (manager) => {
      const cerrada: unknown[] = await manager.query(sql, parametros);
      if (this.filasAfectadas(cerrada) === 0) return false;
      if (estado) {
        await this.registro.registrarEn(
          manager,
          {
            channel: NotificationChannel.EMAIL,
            destino: fila.recipientEmail ?? '',
            titulo: fila.subject,
            contexto: {
              type: fila.type,
              distributorId: fila.distributorId,
              recipientUserId: fila.recipientUserId,
              orderId: fila.relatedOrderId,
            },
            emailOutboxId: fila.emailOutboxId,
          },
          estado,
          error ?? null,
        );
      }
      if (adicional) await adicional(manager);
      return true;
    });
  }

  private mensajeDelError(fila: EmailOutbox, fallo: ErrorDeTransporte): string {
    // Un correo con credencial no vuelca el mensaje del proveedor: podría repetir su contenido.
    return fila.credential ? ERROR_DE_CREDENCIAL : recortarError(fallo);
  }

  private intento(
    kind: TipoDeErrorDelCorreo | 'ok',
    error: string | null,
    inicio: number,
  ): IntentoDeEnvio {
    return {
      at: new Date().toISOString(),
      kind,
      error,
      ms: Date.now() - inicio,
    };
  }

  private conIntento(
    fila: EmailOutbox,
    intento: IntentoDeEnvio,
  ): IntentoDeEnvio[] {
    return [...(fila.attemptLog ?? []), intento].slice(-MAX_INTENTOS_GUARDADOS);
  }

  /** Un `UPDATE … RETURNING` de TypeORM devuelve `[filas, cantidad]`. */
  private filasAfectadas(resultado: unknown): number {
    const lista = resultado as unknown[];
    const filas = Array.isArray(lista[0]) ? lista[0] : lista;
    return filas.length;
  }
}
