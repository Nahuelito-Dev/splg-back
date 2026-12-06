import { ConflictException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, Repository, SelectQueryBuilder } from 'typeorm';
import { conCodigo } from '../../common/errors/con-codigo';
import { UsersService } from '../../users/users.service';
import { estaAbierto, LeadStatus } from '../domain/lead.enums';
import { LeadEvent } from '../entities/lead-event.entity';
import { Lead } from '../entities/lead.entity';
import { LeadMapper } from '../presentation/lead.mapper';
import type {
  QueryLeadEventsDto,
  QueryLeadFiltersDto,
  QueryLeadsDto,
} from '../presentation/dto/lead-input.dto';
import type {
  LeadAssigneeDto,
  LeadCountsDto,
  LeadDetailDto,
  LeadEventListResponseDto,
  LeadListResponseDto,
  LeadOnboardingDraftDto,
} from '../presentation/dto/lead-response.dto';
import { CODIGOS_DE_LEAD, leadInexistente } from './lead-errors';

/** Filas que lee el exporte por vez. */
export const LOTE_DE_EXPORTE = 500;

const TOPE_DE_REPETIDOS = 20;

function escaparLike(texto: string): string {
  return texto.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Las lecturas de leads para el panel de la plataforma. */
@Injectable()
export class LeadQueriesService {
  constructor(
    @InjectRepository(Lead) private readonly leads: Repository<Lead>,
    @InjectRepository(LeadEvent)
    private readonly eventos: Repository<LeadEvent>,
    private readonly usuarios: UsersService,
  ) {}

  /** A quién se le puede asignar un lead: los mismos que acepta `esSuperAdminActivo`. */
  async responsables(): Promise<LeadAssigneeDto[]> {
    const usuarios = await this.usuarios.superAdminsActivos();
    return usuarios.map((u) => LeadMapper.toAssignee(u));
  }

  async listar(
    filtros: QueryLeadsDto,
    userId: string,
  ): Promise<LeadListResponseDto> {
    const qb = this.base(filtros, userId, true)
      .orderBy('l.lastActivityAt', 'DESC')
      .addOrderBy('l.leadId', 'DESC')
      .take(filtros.limit)
      .skip(filtros.offset);
    const [filas, total] = await qb.getManyAndCount();
    return {
      items: filas.map((l) => LeadMapper.toSummary(l)),
      total,
      counts: await this.contarPorEstado(filtros, userId),
    };
  }

  /** Cuántos hay en cada estado con los demás filtros (para las pestañas). */
  async contarPorEstado(
    filtros: QueryLeadFiltersDto,
    userId: string,
  ): Promise<LeadCountsDto> {
    const filas = await this.base(
      { ...filtros, status: undefined },
      userId,
      false,
    )
      .select('l.status', 'status')
      .addSelect('COUNT(*)', 'n')
      .groupBy('l.status')
      .getRawMany<{ status: LeadStatus; n: string }>();
    const conteo: LeadCountsDto = {
      new: 0,
      in_review: 0,
      contacted: 0,
      in_progress: 0,
      won: 0,
      customer: 0,
      discarded: 0,
    };
    for (const fila of filas) conteo[fila.status] = Number(fila.n);
    return conteo;
  }

  async ficha(leadId: string): Promise<LeadDetailDto> {
    const lead = await this.cargar(leadId);
    const repetidos = lead.dedupeKey
      ? await this.leads
          .createQueryBuilder('l')
          .where('l.dedupeKey = :clave', { clave: lead.dedupeKey })
          .andWhere('l.leadId <> :id', { id: lead.leadId })
          .orderBy('l.createdAt', 'DESC')
          .take(TOPE_DE_REPETIDOS)
          .getMany()
      : [];
    return LeadMapper.toDetail(lead, repetidos);
  }

  async historial(
    leadId: string,
    query: QueryLeadEventsDto,
  ): Promise<LeadEventListResponseDto> {
    await this.cargar(leadId);
    const [filas, total] = await this.eventos
      .createQueryBuilder('e')
      .leftJoinAndSelect('e.actor', 'a')
      .where('e.leadId = :leadId', { leadId })
      .orderBy('e.createdAt', 'DESC')
      .addOrderBy('e.eventId', 'DESC')
      .take(query.limit)
      .skip(query.offset)
      .getManyAndCount();
    return { items: filas.map((e) => LeadMapper.toEvent(e)), total };
  }

  async borradorDeAlta(leadId: string): Promise<LeadOnboardingDraftDto> {
    const lead = await this.cargar(leadId);
    if (!estaAbierto(lead.status)) {
      throw conCodigo(
        ConflictException,
        409,
        'El lead ya es cliente o está descartado: no se puede dar de alta una empresa desde él',
        CODIGOS_DE_LEAD.NOT_CONVERTIBLE,
      );
    }
    return {
      leadId: lead.leadId,
      companyName: lead.companyName ?? lead.contactName,
      city: lead.city,
      adminEmail: lead.email,
      adminName: lead.contactName,
      adminPhone: lead.phone,
    };
  }

  /** Un lote de filas del exporte (mismos filtros que el listado, sin tope de página). */
  async lote(
    filtros: QueryLeadFiltersDto,
    userId: string,
    desde: number,
  ): Promise<{ filas: Lead[]; total: number }> {
    const [filas, total] = await this.base(filtros, userId, true)
      .orderBy('l.lastActivityAt', 'DESC')
      .addOrderBy('l.leadId', 'DESC')
      .take(LOTE_DE_EXPORTE)
      .skip(desde)
      .getManyAndCount();
    return { filas, total };
  }

  private async cargar(leadId: string): Promise<Lead> {
    const lead = await this.leads
      .createQueryBuilder('l')
      .leftJoinAndSelect('l.assignee', 'a')
      .leftJoinAndSelect('l.convertedDistributor', 'd')
      .where('l.leadId = :leadId', { leadId })
      .getOne();
    if (!lead) throw leadInexistente();
    return lead;
  }

  private base(
    f: QueryLeadFiltersDto,
    userId: string,
    conResponsable: boolean,
  ): SelectQueryBuilder<Lead> {
    const qb = this.leads.createQueryBuilder('l');
    if (conResponsable) qb.leftJoinAndSelect('l.assignee', 'a');
    if (f.status?.length)
      qb.andWhere('l.status IN (:...estados)', { estados: f.status });
    if (f.source?.length)
      qb.andWhere('l.source IN (:...origenes)', { origenes: f.source });
    if (f.assignedTo === 'none') qb.andWhere('l.assignedTo IS NULL');
    else if (f.assignedTo === 'me') {
      qb.andWhere('l.assignedTo = :yo', { yo: userId });
    } else if (f.assignedTo) {
      qb.andWhere('l.assignedTo = :responsable', { responsable: f.assignedTo });
    }
    if (f.from) {
      qb.andWhere(
        `l.createdAt >= CAST(:desde AS date)::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires'`,
        {
          desde: f.from,
        },
      );
    }
    if (f.to) {
      qb.andWhere(
        `l.createdAt < (CAST(:hasta AS date) + 1)::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires'`,
        { hasta: f.to },
      );
    }
    const q = f.q?.trim();
    if (q) {
      const patron = `%${escaparLike(q)}%`;
      const digitos = q.replace(/\D/g, '');
      qb.andWhere(
        new Brackets((w) => {
          w.where(`l.contactName ILIKE :patron ESCAPE '\\'`, { patron })
            .orWhere(`l.companyName ILIKE :patron ESCAPE '\\'`)
            .orWhere(`l.email ILIKE :patron ESCAPE '\\'`)
            .orWhere(`l.phone ILIKE :patron ESCAPE '\\'`)
            .orWhere(`l.city ILIKE :patron ESCAPE '\\'`);
          if (digitos.length >= 6) {
            w.orWhere('l.phone LIKE :digitos', { digitos: `%${digitos}%` });
          }
        }),
      );
    }
    return qb;
  }
}
