import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { errorMessage } from '../common/errors/error-message';
import {
  EVENTO_NOTIFICAR_ADMIN,
  NotificarAdminEvent,
} from '../common/events/notificar-admin.event';
import { AdminGateway } from '../gateways/admin.gateway';
import { AdminNotificationMapper } from './admin-notifications.mapper';
import { AdminNotificationsService } from './admin-notifications.service';
import { AdminNotification } from './entities/admin-notification.entity';

/** Evento del socket del panel con cada aviso nuevo de la bandeja. */
export const EVENTO_AVISO_EN_VIVO = 'admin:notification';

/**
 * Entrega los pedidos de aviso a los administradores: los guarda en la
 * bandeja, los empuja por el socket y, si el aviso lo pide, manda el correo.
 * Es best-effort: un error se registra y nunca llega a quien emitió el evento.
 */
@Injectable()
export class AdminNotificationsListener {
  private readonly logger = new Logger(AdminNotificationsListener.name);

  constructor(
    private readonly bandeja: AdminNotificationsService,
    private readonly gateway: AdminGateway,
  ) {}

  @OnEvent(EVENTO_NOTIFICAR_ADMIN, { async: true })
  async handle(evento: NotificarAdminEvent): Promise<void> {
    try {
      const aviso = await this.bandeja.registrar(evento);
      // Repetido: ni socket ni correo, ya se avisó la primera vez.
      if (!aviso) return;
      this.empujarAlPanel(aviso);
    } catch (error) {
      this.logger.warn(
        `No se pudo entregar el aviso ${evento.kind} (${evento.dedupeKey}): ${errorMessage(error)}`,
      );
    }
  }

  private empujarAlPanel(aviso: AdminNotification): void {
    try {
      // Un aviso para una persona: sólo a sus conexiones, nunca a la sala de la empresa.
      if (aviso.recipientUserId) {
        this.gateway.emitirAUsuario(
          aviso.recipientUserId,
          EVENTO_AVISO_EN_VIVO,
          AdminNotificationMapper.toLiveDto(aviso),
        );
        return;
      }
      this.gateway.notifyAdmins(
        EVENTO_AVISO_EN_VIVO,
        AdminNotificationMapper.toLiveDto(aviso),
        aviso.distributorId,
      );
    } catch (error) {
      this.logger.warn(
        `No se pudo emitir el aviso ${aviso.notificationId} por el socket: ${errorMessage(error)}`,
      );
    }
  }
}
