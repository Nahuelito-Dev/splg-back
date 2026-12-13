import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { errorMessage } from '../../common/errors/error-message';
import { pedirAvisoAlAdmin } from '../../common/events/aviso-al-admin';
import { ZONA_ARGENTINA } from '../../common/utils/dias-argentina';
import { ProcessName } from '../../process-run/domain/process-catalog';
import {
  marcarSaltada,
  marcarSinTrabajo,
  registrarErrorAtrapado,
} from '../../process-run/process-run.context';
import { ConRegistro } from '../../process-run/process-run.recorder';
import { RedisService } from '../../redis/redis.service';
import {
  avisoDeEmpresaSinAdministrador,
  avisoDeLaPruebaPorVencer,
  avisoDeLaPruebaVencida,
  diasParaElFin,
  HORAS_DE_GRACIA_DE_UNA_EMPRESA_NUEVA,
  umbralDeAviso,
  vencioYSeAviso,
  type AvisoDeEmpresa,
} from '../domain/avisos-de-empresas';

export interface ResultadoDeLaVigilanciaDeEmpresas {
  trialEnding: number;
  trialEnded: number;
  withoutAdmin: number;
}

interface EmpresaEnPrueba {
  id: string;
  nombre: string;
  fin: Date | string;
}

interface EmpresaSinAdministrador {
  id: string;
  nombre: string;
}

/**
 * La vigilancia diaria de las empresas, para la bandeja de la plataforma:
 * pruebas que vencen (7, 3 y 1 día antes) o que vencieron, y empresas sin
 * ningún administrador que pueda entrar. Corre a las 9:00 de Argentina; con
 * varias instancias corre una sola (cerrojo). No toca a las empresas dadas de
 * baja, suspendidas ni a la propia de la plataforma, ni avisa de lo que la
 * plataforma acaba de hacer (una empresa recién creada tiene su tiempo para
 * recibir a su primer administrador). Idempotente: cada aviso lleva una clave
 * que la bandeja no repite.
 */
@Injectable()
export class CompanyWatchCron {
  static readonly CERROJO = 'cron:company-trial-watch';
  static readonly CERROJO_TTL_MS = 5 * 60_000;

  private readonly logger = new Logger(CompanyWatchCron.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly events: EventEmitter2,
    private readonly redis: RedisService,
  ) {}

  @Cron('0 0 9 * * *', { timeZone: ZONA_ARGENTINA })
  @ConRegistro(ProcessName.COMPANY_TRIAL_WATCH)
  async vigilar(): Promise<ResultadoDeLaVigilanciaDeEmpresas | undefined> {
    try {
      const bloqueo = await this.redis.withLock(
        CompanyWatchCron.CERROJO,
        CompanyWatchCron.CERROJO_TTL_MS,
        () => this.barrer(),
      );
      if (bloqueo.obtenido) return bloqueo.valor;
      marcarSaltada();
      this.logger.log(
        'Vigilancia de empresas: la está procesando otra instancia',
      );
    } catch (error) {
      registrarErrorAtrapado(error, true);
      this.logger.error(
        `Vigilancia de empresas: la ejecución falló: ${errorMessage(error)}`,
      );
    }
    return undefined;
  }

  async barrer(
    ahora: Date = new Date(),
  ): Promise<ResultadoDeLaVigilanciaDeEmpresas> {
    const [enPrueba, sinAdministrador] = await Promise.all([
      this.empresasEnPrueba(),
      this.empresasSinAdministrador(ahora),
    ]);
    const resultado: ResultadoDeLaVigilanciaDeEmpresas = {
      trialEnding: 0,
      trialEnded: 0,
      withoutAdmin: 0,
    };
    for (const e of enPrueba) {
      const fin = new Date(e.fin);
      const empresa = { id: e.id, nombre: e.nombre };
      if (vencioYSeAviso(ahora, fin)) {
        this.avisar(empresa.id, avisoDeLaPruebaVencida(empresa, fin));
        resultado.trialEnded += 1;
        continue;
      }
      const umbral = umbralDeAviso(diasParaElFin(ahora, fin));
      if (umbral === null) continue;
      this.avisar(empresa.id, avisoDeLaPruebaPorVencer(empresa, fin, umbral));
      resultado.trialEnding += 1;
    }
    for (const e of sinAdministrador) {
      this.avisar(e.id, avisoDeEmpresaSinAdministrador(e, ahora));
      resultado.withoutAdmin += 1;
    }
    if (enPrueba.length === 0 && sinAdministrador.length === 0) {
      marcarSinTrabajo();
    }
    return resultado;
  }

  private avisar(empresaId: string, aviso: AvisoDeEmpresa): void {
    pedirAvisoAlAdmin(this.events, this.logger, {
      distributorId: null,
      kind: aviso.kind,
      title: aviso.title,
      body: aviso.body,
      link: { entity: 'company', id: empresaId },
      dedupeKey: aviso.dedupeKey,
    });
  }

  /** Empresas vigentes (no de baja, no suspendidas, no la propia) que están en prueba con fecha de fin. */
  private empresasEnPrueba(): Promise<EmpresaEnPrueba[]> {
    return this.dataSource.query<EmpresaEnPrueba[]>(
      `SELECT d."distributor_id" AS id, d."name" AS nombre, s."trial_ends_at" AS fin
         FROM "distributor" d
         JOIN "distributor_subscription" s ON s."distributor_id" = d."distributor_id"
        WHERE d."deletedAt" IS NULL
          AND d."status" = 'active'
          AND d."owned_by_platform" = false
          AND s."is_internal" = false
          AND s."status" = 'trial'
          AND s."trial_ends_at" IS NOT NULL`,
    );
  }

  /**
   * Empresas activas o en prueba sin ningún administrador dado de alta y no
   * bloqueado, salvo las que se crearon hace menos de un día.
   */
  private empresasSinAdministrador(
    ahora: Date,
  ): Promise<EmpresaSinAdministrador[]> {
    const creadasAntesDe = new Date(
      ahora.getTime() - HORAS_DE_GRACIA_DE_UNA_EMPRESA_NUEVA * 3_600_000,
    );
    return this.dataSource.query<EmpresaSinAdministrador[]>(
      `SELECT d."distributor_id" AS id, d."name" AS nombre
         FROM "distributor" d
         JOIN "distributor_subscription" s ON s."distributor_id" = d."distributor_id"
        WHERE d."deletedAt" IS NULL
          AND d."status" = 'active'
          AND d."owned_by_platform" = false
          AND s."is_internal" = false
          AND s."status" IN ('active', 'trial')
          AND d."createdAt" <= $1
          AND NOT EXISTS (
            SELECT 1
              FROM "admin" a
              JOIN "user" u ON u."user_id" = a."user_id"
              JOIN "role" r ON r."role_id" = u."role_id"
             WHERE a."distributor_id" = d."distributor_id"
               AND u."blocked" = false
               AND u."deletedAt" IS NULL
               AND r."type" = 'admin'
               AND r."deletedAt" IS NULL)`,
      [creadasAntesDe],
    );
  }
}
