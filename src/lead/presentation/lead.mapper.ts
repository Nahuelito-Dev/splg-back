import type { LeadEvent } from '../entities/lead-event.entity';
import type { Lead } from '../entities/lead.entity';
import type {
  LeadAssigneeDto,
  LeadDetailDto,
  LeadEventDto,
  LeadPersonDto,
  LeadSummaryDto,
} from './dto/lead-response.dto';

interface ConNombre {
  userId: string;
  fullName?: string;
}

function persona(usuario: ConNombre | null | undefined): LeadPersonDto | null {
  return usuario
    ? { userId: usuario.userId, name: usuario.fullName?.trim() || 'Sin nombre' }
    : null;
}

/** De la entidad al DTO de salida: ningún campo sale sin que alguien lo haya decidido. */
export const LeadMapper = {
  toAssignee(usuario: ConNombre & { email?: string }): LeadAssigneeDto {
    return {
      userId: usuario.userId,
      fullName: usuario.fullName?.trim() || 'Sin nombre',
      email: usuario.email ?? null,
    };
  },

  toSummary(lead: Lead): LeadSummaryDto {
    return {
      leadId: lead.leadId,
      source: lead.source,
      status: lead.status,
      contactName: lead.contactName,
      companyName: lead.companyName,
      city: lead.city,
      driversCount: lead.driversCount,
      ordersPerDay: lead.ordersPerDay,
      email: lead.email,
      phone: lead.phone,
      assignedTo: persona(lead.assignee),
      discardReason: lead.discardReason,
      lastActivityAt: lead.lastActivityAt.toISOString(),
      createdAt: lead.createdAt.toISOString(),
    };
  },

  toDetail(lead: Lead, repetidos: readonly Lead[]): LeadDetailDto {
    const empresa = lead.convertedDistributor;
    return {
      ...LeadMapper.toSummary(lead),
      message: lead.message,
      formPayload: lead.formPayload,
      utm: lead.utm,
      discardNote: lead.discardNote,
      company: empresa
        ? {
            distributorId: empresa.distributorId,
            name: empresa.name,
            slug: empresa.slug,
          }
        : null,
      onboardingId: lead.onboardingId,
      repeated: repetidos.map((r) => ({
        leadId: r.leadId,
        source: r.source,
        status: r.status,
        createdAt: r.createdAt.toISOString(),
      })),
      updatedAt: lead.updatedAt.toISOString(),
    };
  },

  toEvent(evento: LeadEvent): LeadEventDto {
    return {
      eventId: evento.eventId,
      type: evento.type,
      fromStatus: evento.fromStatus,
      toStatus: evento.toStatus,
      note: evento.note,
      payload: evento.payload,
      actor: persona(evento.actor),
      createdAt: evento.createdAt.toISOString(),
    };
  },
};
