import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThanOrEqual, Repository } from 'typeorm';
import { errorMessage } from '../../common/errors/error-message';
import { ProcessName } from '../../process-run/domain/process-catalog';
import {
  marcarSaltada,
  registrarErrorAtrapado,
} from '../../process-run/process-run.context';
import { ConRegistro } from '../../process-run/process-run.recorder';
import { RedisService } from '../../redis/redis.service';
import { LeadStatus } from '../domain/lead.enums';
import { Lead } from '../entities/lead.entity';
import { LeadNoticesService } from './lead-notices.service';

/** Horas sin actividad a partir de las cuales un lead nuevo se recuerda. */
export const HORAS_SIN_TOCAR = 24;
/** Tope de avisos por corrida: lo que sobre lo toma la siguiente. */
export const MAX_RECORDATORIOS_POR_CORRIDA = 200;

export interface ResultadoDelRecordatorio {
  reminded: number;
}

/**
 * Un lead `new` que nadie tocó en 24 horas genera un aviso en la bandeja de la
 * plataforma. El aviso se repite sólo si el lead tuvo actividad nueva (la
 * clave lleva la hora de la última actividad), así que correr cada hora no
 * llena la bandeja. Con varias instancias corre una sola (cerrojo).
 */
@Injectable()
export class LeadReminderCron {
  static readonly CERROJO = 'cron:lead-reminder';
  static readonly CERROJO_TTL_MS = 5 * 60_000;

  private readonly logger = new Logger(LeadReminderCron.name);

  constructor(
    @InjectRepository(Lead) private readonly leads: Repository<Lead>,
    private readonly avisos: LeadNoticesService,
    private readonly redis: RedisService,
  ) {}

  @Cron('0 20 * * * *') // cada hora, al minuto 20
  @ConRegistro(ProcessName.LEAD_REMINDER)
  async recordar(): Promise<ResultadoDelRecordatorio | undefined> {
    try {
      const bloqueo = await this.redis.withLock(
        LeadReminderCron.CERROJO,
        LeadReminderCron.CERROJO_TTL_MS,
        () => this.barrer(),
      );
      if (bloqueo.obtenido) return bloqueo.valor;
      marcarSaltada();
      this.logger.log(
        'Recordatorio de leads: lo está procesando otra instancia',
      );
    } catch (error) {
      registrarErrorAtrapado(error, true);
      this.logger.error(
        `Recordatorio de leads: la ejecución falló: ${errorMessage(error)}`,
      );
    }
    return undefined;
  }

  async barrer(ahora: Date = new Date()): Promise<ResultadoDelRecordatorio> {
    const corte = new Date(ahora.getTime() - HORAS_SIN_TOCAR * 3_600_000);
    const pendientes = await this.leads.find({
      where: { status: LeadStatus.NEW, lastActivityAt: LessThanOrEqual(corte) },
      order: { lastActivityAt: 'ASC' },
      take: MAX_RECORDATORIOS_POR_CORRIDA,
    });
    for (const lead of pendientes) this.avisos.recordarSinTocar(lead);
    return { reminded: pendientes.length };
  }
}
