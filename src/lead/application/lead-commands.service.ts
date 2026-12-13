import { ConflictException, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { conCodigo } from '../../common/errors/con-codigo';
import { UsersService } from '../../users/users.service';
import type { AdminNotification } from '../../admin-notifications/entities/admin-notification.entity';
import { claveDeRepetidos } from '../domain/lead-contacto';
import {
  decidirConversionPorAlta,
  decidirTransicion,
} from '../domain/lead-status.machine';
import {
  LeadEventType,
  LeadSource,
  LeadStatus,
  estaAbierto,
} from '../domain/lead.enums';
import { LeadEvent } from '../entities/lead-event.entity';
import { Lead } from '../entities/lead.entity';
import {
  AddLeadNoteDto,
  ChangeLeadStatusDto,
  CreateLeadDto,
  UpdateLeadDto,
} from '../presentation/dto/lead-input.dto';
import {
  CODIGOS_DE_LEAD,
  cerradoParaEditar,
  excepcionDelRechazo,
  faltaElContacto,
  leadInexistente,
  responsableInvalido,
} from './lead-errors';
import { LeadNoticesService } from './lead-notices.service';

/**
 * Lo que el equipo de OrixTech hace con un lead: cargarlo, editarlo, moverlo de
 * estado, anotarlo y darlo de baja. El estado pasa siempre por la máquina de
 * estados del dominio, nunca por un `update` directo. Cada cambio es una
 * transacción con el lead bloqueado y deja su renglón en el historial.
 */
@Injectable()
export class LeadCommandsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly usuarios: UsersService,
    private readonly avisos: LeadNoticesService,
  ) {}

  async crear(dto: CreateLeadDto, actorUserId: string): Promise<string> {
    const email = dto.email ?? null;
    const phone = dto.phone ?? null;
    if (!email && !phone) throw faltaElContacto();
    const responsable = dto.assignedTo ?? null;
    if (responsable) await this.exigirResponsable(responsable);

    let aviso: AdminNotification | null = null;
    const leadId = await this.dataSource.transaction(async (manager) => {
      const lead = await manager.getRepository(Lead).save(
        manager.getRepository(Lead).create({
          source: dto.source ?? LeadSource.MANUAL,
          status: LeadStatus.NEW,
          contactName: dto.contactName,
          companyName: dto.companyName ?? null,
          city: dto.city ?? null,
          driversCount: dto.driversCount ?? null,
          ordersPerDay: dto.ordersPerDay ?? null,
          email,
          phone,
          message: dto.message ?? null,
          formPayload: { ...dto },
          utm: null,
          assignedTo: responsable,
          dedupeKey: claveDeRepetidos(email, phone),
          lastActivityAt: new Date(),
        }),
      );
      await this.registrar(manager, {
        leadId: lead.leadId,
        type: LeadEventType.CREATED,
        toStatus: LeadStatus.NEW,
        payload: { source: lead.source },
        actorUserId,
      });
      if (responsable) {
        await this.registrar(manager, {
          leadId: lead.leadId,
          type: LeadEventType.ASSIGNED,
          payload: { from: null, to: responsable },
          actorUserId,
        });
      }
      // Una carga manual avisa sólo por la bandeja del panel (sin correo ni WhatsApp); el aviso
      // queda guardado con el lead y el socket sale después del commit.
      aviso = await this.avisos.guardarEnLaBandeja(
        manager,
        lead,
        `${lead.leadId}:created`,
        false,
      );
      return lead.leadId;
    });
    this.avisos.empujarAlPanel(aviso);
    return leadId;
  }

  /** Comprueba un lead para el asistente, sin reservarlo ni escribir nada. */
  async validarConvertible(leadId: string): Promise<void> {
    const lead = await this.dataSource.getRepository(Lead).findOne({
      where: { leadId },
    });
    if (!lead) throw leadInexistente();
    this.exigirConvertible(lead.status);
  }

  /**
   * Convierte el lead en la transacción que creó su empresa. El bloqueo evita
   * que dos altas simultáneas conviertan el mismo lead.
   */
  async convertirDesdeAlta(
    manager: EntityManager,
    datos: {
      leadId: string;
      distributorId: string;
      onboardingId: string;
      actorUserId: string;
    },
  ): Promise<void> {
    const lead = await this.bloquear(manager, datos.leadId);
    this.exigirConvertible(lead.status);
    const desde = lead.status;
    lead.status = LeadStatus.CUSTOMER;
    lead.convertedDistributorId = datos.distributorId;
    lead.onboardingId = datos.onboardingId;
    lead.lastActivityAt = new Date();
    await manager.getRepository(Lead).save(lead);
    await this.registrar(manager, {
      leadId: lead.leadId,
      type: LeadEventType.CONVERTED,
      fromStatus: desde,
      toStatus: LeadStatus.CUSTOMER,
      payload: {
        distributorId: datos.distributorId,
        onboardingId: datos.onboardingId,
      },
      actorUserId: datos.actorUserId,
    });
  }

  async actualizar(
    leadId: string,
    dto: UpdateLeadDto,
    actorUserId: string,
  ): Promise<void> {
    if (dto.assignedTo) await this.exigirResponsable(dto.assignedTo);
    await this.dataSource.transaction(async (manager) => {
      const lead = await this.bloquear(manager, leadId);
      if (!estaAbierto(lead.status)) throw cerradoParaEditar();

      const antes = lead.assignedTo;
      if (dto.contactName !== undefined) lead.contactName = dto.contactName;
      if (dto.companyName !== undefined) lead.companyName = dto.companyName;
      if (dto.city !== undefined) lead.city = dto.city;
      if (dto.driversCount !== undefined) lead.driversCount = dto.driversCount;
      if (dto.ordersPerDay !== undefined) lead.ordersPerDay = dto.ordersPerDay;
      if (dto.email !== undefined) lead.email = dto.email;
      if (dto.phone !== undefined) lead.phone = dto.phone;
      if (dto.message !== undefined) lead.message = dto.message;
      if (dto.assignedTo !== undefined) lead.assignedTo = dto.assignedTo;
      if (!lead.email && !lead.phone) throw faltaElContacto();
      lead.dedupeKey = claveDeRepetidos(lead.email, lead.phone);
      lead.lastActivityAt = new Date();
      await manager.getRepository(Lead).save(lead);

      if (dto.assignedTo !== undefined && dto.assignedTo !== antes) {
        await this.registrar(manager, {
          leadId,
          type: LeadEventType.ASSIGNED,
          payload: { from: antes, to: dto.assignedTo },
          actorUserId,
        });
      }
    });
  }

  async cambiarEstado(
    leadId: string,
    dto: ChangeLeadStatusDto,
    actorUserId: string,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const lead = await this.bloquear(manager, leadId);
      const decision = decidirTransicion({
        desde: lead.status,
        hacia: dto.status,
        note: dto.note,
        discardReason: dto.discardReason,
        discardNote: dto.discardNote,
      });
      if (!decision.permitida) throw excepcionDelRechazo(decision.motivo);

      const desde = lead.status;
      const motivoAnterior = lead.discardReason;
      lead.status = dto.status;
      lead.discardReason = decision.discardReason;
      lead.discardNote = decision.discardNote;
      lead.lastActivityAt = new Date();
      await manager.getRepository(Lead).save(lead);
      await this.registrar(manager, {
        leadId,
        type: LeadEventType.STATUS_CHANGED,
        fromStatus: desde,
        toStatus: dto.status,
        note: decision.note,
        payload:
          decision.discardReason !== null
            ? {
                discardReason: decision.discardReason,
                discardNote: decision.discardNote,
              }
            : motivoAnterior !== null
              ? { reopenedFrom: motivoAnterior }
              : null,
        actorUserId,
      });
    });
  }

  async agregarNota(
    leadId: string,
    dto: AddLeadNoteDto,
    actorUserId: string,
  ): Promise<LeadEvent> {
    return this.dataSource.transaction(async (manager) => {
      const lead = await this.bloquear(manager, leadId);
      lead.lastActivityAt = new Date();
      await manager.getRepository(Lead).save(lead);
      return this.registrar(manager, {
        leadId,
        type: LeadEventType.NOTE,
        note: dto.note,
        actorUserId,
      });
    });
  }

  /** Baja lógica (spam). Un lead que ya es cliente queda: es la huella de la empresa que se dio de alta. */
  async darDeBaja(leadId: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const lead = await this.bloquear(manager, leadId);
      if (lead.status === LeadStatus.CUSTOMER) {
        throw conCodigo(
          ConflictException,
          409,
          'El lead ya es cliente: no se da de baja',
          CODIGOS_DE_LEAD.IS_CUSTOMER,
        );
      }
      await manager.getRepository(Lead).softRemove(lead);
    });
  }

  private async bloquear(
    manager: EntityManager,
    leadId: string,
  ): Promise<Lead> {
    const lead = await manager.getRepository(Lead).findOne({
      where: { leadId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!lead) throw leadInexistente();
    return lead;
  }

  private exigirConvertible(status: LeadStatus): void {
    const decision = decidirConversionPorAlta(status);
    if (!decision.permitida) throw excepcionDelRechazo(decision.motivo);
  }

  private registrar(
    manager: EntityManager,
    datos: Pick<LeadEvent, 'leadId' | 'type' | 'actorUserId'> &
      Partial<Pick<LeadEvent, 'fromStatus' | 'toStatus' | 'note' | 'payload'>>,
  ): Promise<LeadEvent> {
    const repo = manager.getRepository(LeadEvent);
    return repo.save(
      repo.create({
        fromStatus: null,
        toStatus: null,
        note: null,
        payload: null,
        ...datos,
      }),
    );
  }

  private async exigirResponsable(userId: string): Promise<void> {
    if (!(await this.usuarios.esSuperAdminActivo(userId))) {
      throw responsableInvalido();
    }
  }
}
