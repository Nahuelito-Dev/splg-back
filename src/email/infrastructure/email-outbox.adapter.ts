import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { errorMessage } from '../../common/errors/error-message';
import { ContextoDeTraza } from '../../common/traza/contexto-de-traza';
import {
  enmascararCorreo,
  normalizarTipo,
  recortarTitulo,
} from '../../notification-log/domain/aviso';
import { definicionDeCorreo } from '../catalogo-de-correos';
import { validarCredencial } from '../credencial-de-correo';
import { EmailOutboxWorker } from '../outbox/email-outbox.worker';
import { EmailOutbox } from '../outbox/entities/email-outbox.entity';
import { EmailSenderPort, SendEmailInput } from '../ports/email-sender.port';

const LARGO_MAXIMO_CORREO = 254;
const LARGO_MAXIMO_ASUNTO = 200;
const LARGO_MAXIMO_CLAVE = 200;
const MINUTO_MS = 60_000;

/**
 * Adaptador del `EmailSenderPort` sobre la cola de correos: `send` guarda el
 * correo en `email_outbox` y resuelve. Con la transacción del llamador
 * (`manager`) el correo queda encolado junto con el hecho que lo origina o no
 * queda. El envío real, con sus reintentos, es de `EmailOutboxWorker`.
 *
 * Idempotente: la clave (`dedupeKey`, o una armada con el tipo, el destino, el
 * contenido y el minuto) es única; encolar dos veces lo mismo guarda una sola
 * fila.
 */
@Injectable()
export class EmailOutboxAdapter extends EmailSenderPort {
  private readonly logger = new Logger(EmailOutboxAdapter.name);

  constructor(
    @InjectRepository(EmailOutbox)
    private readonly repo: Repository<EmailOutbox>,
    private readonly moduleRef: ModuleRef,
  ) {
    super();
  }

  async send(input: SendEmailInput): Promise<void> {
    const destino = input.to.trim().slice(0, LARGO_MAXIMO_CORREO);
    const credencial = input.credencial ?? null;
    if (credencial) validarCredencial(credencial);
    if (!credencial && !input.html) {
      throw new Error('El correo no tiene contenido (html o credencial)');
    }
    const tipo = normalizarTipo(input.registro?.type);
    const definicion = definicionDeCorreo(tipo);
    const manager = input.manager ?? this.repo.manager;
    const ahora = new Date();
    const vigenciaMs = input.vigenciaMs ?? definicion.vigenciaMs;
    const distributorId =
      input.registro?.distributorId ??
      (input.registro?.orderId
        ? await this.distribuidoraDelPedido(
            input.registro.orderId,
            input.manager,
          )
        : null);

    const resultado = await manager
      .createQueryBuilder()
      .insert()
      .into(EmailOutbox)
      .values({
        distributorId,
        type: tipo,
        template: credencial?.template ?? null,
        params: (credencial?.params ??
          null) as QueryDeepPartialEntity<EmailOutbox>['params'],
        credential: credencial !== null,
        recipientEmail: destino,
        recipientMasked: enmascararCorreo(destino),
        recipientUserId: input.registro?.recipientUserId ?? null,
        subject:
          recortarTitulo(input.subject)?.slice(0, LARGO_MAXIMO_ASUNTO) ??
          '(sin asunto)',
        html: credencial ? null : (input.html ?? null),
        text: credencial ? null : (input.text ?? null),
        priority: input.prioridad ?? definicion.prioridad,
        expiresAt: new Date(ahora.getTime() + vigenciaMs),
        dedupeKey: this.claveDeDeduplicacion(input, tipo, destino, ahora),
        adminNotificationId: input.adminNotificationId ?? null,
        relatedOrderId: input.registro?.orderId ?? null,
        traceId: ContextoDeTraza.traceIdActual()?.slice(0, 64) ?? null,
      })
      .orIgnore()
      .returning('email_outbox_id')
      .execute();

    const id = (resultado.raw as Array<{ email_outbox_id?: string }>)[0]
      ?.email_outbox_id;
    // Sin transacción del llamador la fila ya está confirmada: lo urgente (el
    // reseteo de contraseña) sale ya. Con transacción lo toma el próximo tic.
    if (
      id &&
      !input.manager &&
      (input.prioridad ?? definicion.prioridad) === 0
    ) {
      this.adelantar(id);
    }
  }

  private claveDeDeduplicacion(
    input: SendEmailInput,
    tipo: string,
    destino: string,
    ahora: Date,
  ): string {
    if (input.dedupeKey) return input.dedupeKey.slice(0, LARGO_MAXIMO_CLAVE);
    const huella = createHash('sha1')
      .update(
        [
          destino.toLowerCase(),
          input.subject,
          input.html ?? JSON.stringify(input.credencial?.params ?? {}),
          Math.floor(ahora.getTime() / MINUTO_MS),
        ].join('|'),
      )
      .digest('hex');
    return `auto:${tipo}:${huella}`.slice(0, LARGO_MAXIMO_CLAVE);
  }

  /** Pide al trabajador que intente ya este correo, sin esperar el tic. Nunca lanza. */
  private adelantar(id: string): void {
    setImmediate(() => {
      try {
        const trabajador = this.moduleRef.get(EmailOutboxWorker, {
          strict: false,
        });
        void trabajador
          .intentarYa(id)
          .catch((error: unknown) =>
            this.logger.warn(
              `No se pudo adelantar el correo ${id}: ${errorMessage(error)}`,
            ),
          );
      } catch (error) {
        this.logger.warn(
          `No se pudo adelantar el correo ${id}: ${errorMessage(error)}`,
        );
      }
    });
  }

  /**
   * La distribuidora del pedido. Si la consulta falla el error se propaga: un
   * correo de empresa no puede quedar encolado como de la plataforma.
   */
  private async distribuidoraDelPedido(
    orderId: string,
    manager?: SendEmailInput['manager'],
  ): Promise<string | null> {
    const filas: Array<{ distributor_id: string | null }> = await (
      manager ?? this.repo.manager
    ).query(`SELECT "distributor_id" FROM "order" WHERE "order_id" = $1`, [
      orderId,
    ]);
    return filas[0]?.distributor_id ?? null;
  }
}
