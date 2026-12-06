import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { EntityManager } from 'typeorm';
import type { ConfiguracionDeLeads } from '../../common/config/leads.config';
import { errorMessage } from '../../common/errors/error-message';
import { AdminNotificationMapper } from '../../admin-notifications/admin-notifications.mapper';
import { AdminNotificationsService } from '../../admin-notifications/admin-notifications.service';
import { EVENTO_AVISO_EN_VIVO } from '../../admin-notifications/admin-notifications.listener';
import type { AdminNotification } from '../../admin-notifications/entities/admin-notification.entity';
import { pedirAvisoAlAdmin } from '../../common/events/aviso-al-admin';
import { NotificarAdminEvent } from '../../common/events/notificar-admin.event';
import { AdminGateway } from '../../gateways/admin.gateway';
import { EnlacesDeLaApp } from '../../email/enlaces-de-la-app';
import { armarCorreo } from '../../email/layout/correo';
import { marcaDePlataforma } from '../../email/layout/marca-de-correo';
import { EmailSenderPort } from '../../email/ports/email-sender.port';
import { UsersService } from '../../users/users.service';
import { LeadSource } from '../domain/lead.enums';
import type { Lead } from '../entities/lead.entity';

/** Entidad del enlace del aviso de la bandeja: lleva a la ficha del lead. */
export const ENLACE_DE_LEAD = 'lead';

export const AVISO_LEAD_NUEVO = 'lead_created';
export const AVISO_LEAD_REPETIDO = 'lead_resubmitted';
export const AVISO_LEAD_SIN_TOCAR = 'lead_untouched';

/** Tipo de la cola de correos (`email_outbox.type`). */
export const CORREO_DE_LEAD = 'LEAD_NOTICE';

const ETIQUETA_DEL_ORIGEN: Readonly<Record<LeadSource, string>> = {
  [LeadSource.LANDING_FORM]: 'el formulario de la landing',
  [LeadSource.WHATSAPP]: 'WhatsApp',
  [LeadSource.MANUAL]: 'una carga manual',
};

function unaLinea(texto: string): string {
  return texto.replace(/\s+/g, ' ').trim();
}

function quien(lead: Lead): string {
  return lead.companyName
    ? `${lead.contactName} (${lead.companyName})`
    : lead.contactName;
}

/**
 * Los avisos al equipo de OrixTech por un lead (LEADS.md §4): el correo va por
 * la cola de correos (con reintentos), en la transacción del hecho; la bandeja
 * de la plataforma también se guarda en esa transacción y el socket sale
 * después del commit. El recordatorio de 24 horas sí va por el listener.
 */
@Injectable()
export class LeadNoticesService {
  private readonly logger = new Logger(LeadNoticesService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly correo: EmailSenderPort,
    private readonly enlaces: EnlacesDeLaApp,
    private readonly usuarios: UsersService,
    private readonly eventos: EventEmitter2,
    private readonly bandeja: AdminNotificationsService,
    private readonly gateway: AdminGateway,
  ) {}

  /** A quién va el correo: las casillas configuradas o, si no hay, los administradores generales. */
  async destinatarios(): Promise<string[]> {
    const casillas =
      this.config.get<ConfiguracionDeLeads>('leads')?.notifyEmails;
    if (casillas && casillas.length > 0) return casillas;
    return this.usuarios.emailsDeSuperAdmins();
  }

  /**
   * Encola un correo por destinatario, dentro de la transacción de quien llama.
   * `clave` identifica el hecho: encolar dos veces lo mismo guarda una sola fila.
   */
  async encolarCorreo(
    manager: EntityManager,
    lead: Lead,
    clave: string,
    repetido: boolean,
    destinatarios: readonly string[],
  ): Promise<void> {
    if (destinatarios.length === 0) {
      this.logger.warn(
        `El lead ${lead.leadId} no tiene a quién avisarle por correo: configurá LEADS_NOTIFY_EMAIL o cargá un administrador general con correo`,
      );
      return;
    }
    const enlace = this.enlaces.panel(`platform/leads/${lead.leadId}`);
    const titulo = repetido
      ? `${quien(lead)} volvió a escribir`
      : `Nuevo lead: ${quien(lead)}`;
    const filas = [
      { etiqueta: 'Nombre', valor: lead.contactName },
      { etiqueta: 'Empresa', valor: lead.companyName ?? '—' },
      { etiqueta: 'Ciudad', valor: lead.city ?? '—' },
      { etiqueta: 'Correo', valor: lead.email ?? '—' },
      { etiqueta: 'Teléfono', valor: lead.phone ?? '—' },
      {
        etiqueta: 'Choferes',
        valor: lead.driversCount === null ? '—' : String(lead.driversCount),
      },
      {
        etiqueta: 'Pedidos por día',
        valor: lead.ordersPerDay === null ? '—' : String(lead.ordersPerDay),
      },
      { etiqueta: 'Origen', valor: ETIQUETA_DEL_ORIGEN[lead.source] },
    ];
    const armado = armarCorreo(marcaDePlataforma(), {
      asunto: unaLinea(titulo),
      preheader: lead.message
        ? unaLinea(lead.message).slice(0, 140)
        : unaLinea(titulo),
      etiqueta: 'Leads',
      titulo: unaLinea(titulo),
      bloques: [
        { tipo: 'datos', filas },
        ...(lead.message
          ? [
              {
                tipo: 'nota' as const,
                tono: 'info' as const,
                titulo: 'Mensaje',
                texto: lead.message,
              },
            ]
          : []),
        { tipo: 'boton', texto: 'Abrir la ficha', url: enlace },
      ],
    });
    for (const to of destinatarios) {
      await this.correo.send({
        to,
        subject: armado.asunto,
        html: armado.html,
        text: armado.text,
        registro: { type: CORREO_DE_LEAD },
        dedupeKey: `lead-notice:${clave}:${to}`.slice(0, 200),
        manager,
      });
    }
  }

  /**
   * Guarda el aviso de la bandeja de la plataforma dentro de la transacción de
   * quien llama: queda o se deshace junto con el lead. Devuelve el aviso (o
   * `null` si ya existía) para empujarlo al panel con `empujarAlPanel` ya
   * confirmada la transacción.
   */
  guardarEnLaBandeja(
    manager: EntityManager,
    lead: Lead,
    clave: string,
    repetido: boolean,
  ): Promise<AdminNotification | null> {
    return this.bandeja.registrar(
      new NotificarAdminEvent(
        null,
        repetido ? AVISO_LEAD_REPETIDO : AVISO_LEAD_NUEVO,
        repetido
          ? `${quien(lead)} volvió a escribir`
          : `Nuevo lead: ${quien(lead)}`,
        lead.message ?? `Llegó por ${ETIQUETA_DEL_ORIGEN[lead.source]}.`,
        { entity: ENLACE_DE_LEAD, id: lead.leadId },
        false,
        `${ENLACE_DE_LEAD}:${clave}`,
      ),
      manager,
    );
  }

  /** Empuja un aviso ya guardado al panel por el socket. Best-effort: ya está en la bandeja. */
  empujarAlPanel(aviso: AdminNotification | null): void {
    if (!aviso) return;
    try {
      this.gateway.notifyPlatform(
        EVENTO_AVISO_EN_VIVO,
        AdminNotificationMapper.toLiveDto(aviso),
      );
    } catch (error) {
      this.logger.warn(
        `No se pudo emitir el aviso ${aviso.notificationId} por el socket: ${errorMessage(error)}`,
      );
    }
  }

  /** Un lead nuevo que lleva más de 24 horas sin que nadie lo toque. */
  recordarSinTocar(lead: Lead): void {
    pedirAvisoAlAdmin(this.eventos, this.logger, {
      distributorId: null,
      kind: AVISO_LEAD_SIN_TOCAR,
      title: `${quien(lead)} espera respuesta hace más de un día`,
      body: 'Nadie tocó este lead en las últimas 24 horas.',
      link: { entity: ENLACE_DE_LEAD, id: lead.leadId },
      dedupeKey: `${ENLACE_DE_LEAD}:${lead.leadId}:untouched:${lead.lastActivityAt.getTime()}`,
    });
  }

  /** Lo que falle al avisar no se propaga: el lead ya está guardado. */
  async sinFallar(accion: () => Promise<void> | void): Promise<void> {
    try {
      await accion();
    } catch (error) {
      this.logger.warn(`No se pudo avisar por un lead: ${errorMessage(error)}`);
    }
  }
}
