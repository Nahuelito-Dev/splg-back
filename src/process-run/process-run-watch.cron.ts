import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { pedirAvisoAlAdmin } from '../common/events/aviso-al-admin';
import { diaArgentino, ZONA_ARGENTINA } from '../common/utils/dias-argentina';
import { DistributorService } from '../distributor/distributor.service';
import { DistributorStatus } from '../distributor/entities/distributor.entity';
import {
  CATALOGO,
  periodoEsperadoSeg,
  ProcessHealth,
  ProcessName,
  ProcessRunStatus,
} from './domain/process-catalog';
import {
  AVISOS_PARA_RESUMIR,
  avisoDelCorte,
  resumenDeAlertas,
  type AlertaDeProceso,
} from './domain/avisos-de-la-vigilancia';
import {
  FACTOR_DE_ATRASO,
  SALUD_CON_ALERTA,
  type CorteDelServidor,
} from './domain/process-health';
import { errorMessage } from '../common/errors/error-message';
import { RedisService } from '../redis/redis.service';
import { ProcessRun } from './entities/process-run.entity';
import { ConRegistro } from './process-run.recorder';
import { ProcessRunService } from './process-run.service';
import { PausasDeProcesos } from './control/pausas-de-procesos';
import { sanitizarError } from './domain/sanitizar-error';

export const RETENCION_POR_DEFECTO_DIAS = 30;
/** Una corrida `running` más vieja que esto se cierra como fallida: el proceso murió sin terminarla. */
const ABANDONO_HORAS = 24;

/** En qué resumen salió cada alerta (una clave de Redis por alerta, con la clave del resumen). */
const CLAVE_DEL_RESUMEN = 'process-run-watch:resumen';
/** Más que el día argentino del dedupe: la clave de un día ya no se vuelve a consultar. */
const VIGENCIA_DEL_RESUMEN_SEG = 36 * 3600;
/** Un corte se avisa mientras es noticia: si terminó hace más que esto, ya no. */
const VIGENCIA_DE_UN_CORTE_MS = 24 * 3600_000;

const TEXTO: Partial<Record<ProcessHealth, string>> = {
  [ProcessHealth.LATE]: 'no corrió a tiempo',
  [ProcessHealth.FAILED]: 'terminó con error',
  [ProcessHealth.STUCK]: 'quedó trabado',
  [ProcessHealth.NEVER]: 'todavía no corrió',
};

/**
 * Vigila los procesos automáticos (F31): cada cinco minutos avisa a la
 * plataforma (bandeja del administrador general) de los que están atrasados,
 * fallaron o quedaron colgados, y
 * una vez por día purga el historial viejo sin perder la última corrida de
 * cada proceso. El aviso no se repite en el día (dedupe por proceso, estado y día).
 */
@Injectable()
export class ProcessRunWatchCron {
  private readonly logger = new Logger(ProcessRunWatchCron.name);

  constructor(
    @InjectRepository(ProcessRun)
    private readonly runs: Repository<ProcessRun>,
    private readonly service: ProcessRunService,
    private readonly distributors: DistributorService,
    private readonly events: EventEmitter2,
    private readonly config: ConfigService,
    @Optional() private readonly pausas?: PausasDeProcesos,
    @Optional() private readonly redis?: RedisService,
  ) {}

  @Cron('0 */5 * * * *')
  @ConRegistro(ProcessName.PROCESS_RUN_WATCH)
  async vigilar(
    ahora: Date = new Date(),
  ): Promise<{ alerts: number; closed: number; gaps: number }> {
    const closed = await this.cerrarAbandonadas(ahora);
    const gaps = await this.avisarCortes(
      (await this.service.cortes(ahora)).filter(
        (c) => ahora.getTime() - c.hasta.getTime() <= VIGENCIA_DE_UN_CORTE_MS,
      ),
    );
    const estados = await this.service.estados(null, ahora);
    // El nombre de cada empresa, para el texto del aviso (una sola consulta).
    const nombres = new Map(
      (await this.distributors.findAll()).map((d) => [d.distributorId, d]),
    );
    const pausas = (await this.pausas?.vigentes(ahora)) ?? [];
    const enPausa = new Set(
      pausas.map((p) => `${p.process}:${p.distributorId ?? ''}`),
    );
    const dia = diaArgentino(ahora);
    const desde = await this.primeraCorrida();
    const candidatas: Array<AlertaDeProceso & { title: string; body: string }> =
      [];
    for (const e of estados) {
      // La vigilancia no se avisa a sí misma: si no corre, nadie la ve.
      if (e.proceso === ProcessName.PROCESS_RUN_WATCH) continue;
      // En pausa (el proceso entero o esa empresa) no es atraso ni falla: se pidió.
      if (
        enPausa.has(`${e.proceso}:`) ||
        (e.distributorId && enPausa.has(`${e.proceso}:${e.distributorId}`))
      ) {
        continue;
      }
      if (!this.merecedoDeAviso(e.salud, e.proceso, desde, ahora)) continue;
      // El monitoreo es de la plataforma: un proceso atrasado, fallido o
      // trabado es un problema técnico, que se avisa a la bandeja de la
      // plataforma (sala `platform`), no a la empresa. Lo que pide una acción
      // del negocio (vencimientos de flota, multas, recompra) lo avisa cada
      // proceso a su empresa, no este monitoreo. De una empresa suspendida o
      // dada de baja no se avisa: sus procesos no corren a propósito.
      const empresa = e.distributorId ? nombres.get(e.distributorId) : null;
      if (
        e.distributorId &&
        (!empresa || empresa.status !== DistributorStatus.ACTIVE)
      ) {
        continue;
      }
      const titulo = CATALOGO[e.proceso].title;
      const deQuien = empresa ? ` de ${empresa.name}` : '';
      candidatas.push({
        dedupeKey: `process-run:${e.proceso}:${e.distributorId ?? 'global'}:${e.salud}:${dia}`,
        nombre: `${titulo}${deQuien} (${TEXTO[e.salud]})`,
        proceso: e.proceso,
        title: `Proceso automático: ${titulo}${deQuien}`,
        body: `«${titulo}»${deQuien} ${TEXTO[e.salud]}.${e.ultima?.error ? ` Último error: ${sanitizarError(e.ultima.error)}` : ''}`,
      });
    }
    const nuevas = await this.sinAvisar(candidatas);
    if (nuevas.length >= AVISOS_PARA_RESUMIR) {
      const resumen = resumenDeAlertas(nuevas, dia);
      pedirAvisoAlAdmin(this.events, this.logger, {
        distributorId: null,
        kind: 'process_run_alert',
        title: resumen.title,
        body: resumen.body,
        link: resumen.link,
        dedupeKey: resumen.dedupeKey,
      });
      await this.anotarResumen(nuevas, resumen.dedupeKey);
    } else {
      for (const a of nuevas) {
        pedirAvisoAlAdmin(this.events, this.logger, {
          distributorId: null,
          kind: 'process_run_alert',
          title: a.title,
          body: a.body,
          link: { entity: 'process-run', id: a.proceso },
          dedupeKey: a.dedupeKey,
        });
      }
    }
    return { alerts: nuevas.length, closed, gaps };
  }

  /**
   * Un aviso por cada corte del servidor (hueco de más de 15 minutos entre
   * corridas de la vigilancia). La clave es el instante en que empezó el corte:
   * la base no lo repite.
   */
  private async avisarCortes(
    cortes: readonly CorteDelServidor[],
  ): Promise<number> {
    const avisos = await this.sinAvisar(cortes.map(avisoDelCorte));
    for (const aviso of avisos) {
      pedirAvisoAlAdmin(this.events, this.logger, {
        distributorId: null,
        kind: 'server_gap',
        title: aviso.title,
        body: aviso.body,
        link: { entity: 'process-run', id: ProcessName.PROCESS_RUN_WATCH },
        dedupeKey: aviso.dedupeKey,
      });
    }
    return avisos.length;
  }

  /**
   * De las alertas de esta pasada, las que todavía no están en la bandeja: ni con
   * su propia clave ni dentro de un resumen. La bandeja (la base) es la que dice
   * qué se avisó: si el proceso cayó antes de guardar un aviso, la pasada
   * siguiente lo vuelve a pedir.
   */
  private async sinAvisar<T extends { dedupeKey: string }>(
    candidatas: readonly T[],
  ): Promise<T[]> {
    if (candidatas.length === 0) return [];
    const resumenes = await Promise.all(
      candidatas.map((c) => this.resumenDe(c.dedupeKey)),
    );
    const guardados = await this.service.avisosGuardados([
      ...new Set([
        ...candidatas.map((c) => c.dedupeKey),
        ...resumenes.filter((r): r is string => r !== null),
      ]),
    ]);
    return candidatas.filter((c, i) => {
      const resumen = resumenes[i];
      return (
        !guardados.has(c.dedupeKey) &&
        !(resumen !== null && guardados.has(resumen))
      );
    });
  }

  /** La clave del resumen en que salió esa alerta, o `null`. Sin Redis, ninguna: a lo sumo se repite un aviso. */
  private async resumenDe(dedupeKey: string): Promise<string | null> {
    try {
      return (
        (await this.redis?.get(`${CLAVE_DEL_RESUMEN}:${dedupeKey}`)) ?? null
      );
    } catch (error) {
      this.logger.warn(
        `No se pudo consultar lo ya avisado (${errorMessage(error)})`,
      );
      return null;
    }
  }

  /** Anota en qué resumen salió cada alerta, para todas las instancias y después de un reinicio. */
  private async anotarResumen(
    alertas: readonly { dedupeKey: string }[],
    claveDelResumen: string,
  ): Promise<void> {
    try {
      for (const a of alertas) {
        await this.redis?.setex(
          `${CLAVE_DEL_RESUMEN}:${a.dedupeKey}`,
          VIGENCIA_DEL_RESUMEN_SEG,
          claveDelResumen,
        );
      }
    } catch (error) {
      this.logger.warn(`No se pudo anotar lo avisado (${errorMessage(error)})`);
    }
  }

  /**
   * `failed`, `late` y `stuck` avisan siempre. `never` sólo cuando el monitoreo ya
   * lleva más de 1,5 períodos del proceso (si no, el primer día tras activarlo
   * avisaría de todos los procesos que todavía no les tocó correr).
   */
  private merecedoDeAviso(
    salud: ProcessHealth,
    proceso: ProcessName,
    desde: Date | null,
    ahora: Date,
  ): boolean {
    if (SALUD_CON_ALERTA.has(salud)) return true;
    if (salud !== ProcessHealth.NEVER || !desde) return false;
    return (
      ahora.getTime() - desde.getTime() >
      FACTOR_DE_ATRASO * periodoEsperadoSeg(proceso) * 1000
    );
  }

  /** La corrida más vieja que se conserva: desde cuándo se está monitoreando. */
  private async primeraCorrida(): Promise<Date | null> {
    const fila = await this.runs
      .createQueryBuilder('r')
      .select('MIN(r.startedAt)', 'desde')
      .getRawOne<{ desde: Date | null }>();
    return fila?.desde ? new Date(fila.desde) : null;
  }

  /** Las `running` de más de un día son de un proceso que murió: quedan como fallidas. */
  private async cerrarAbandonadas(ahora: Date): Promise<number> {
    const corte = new Date(ahora.getTime() - ABANDONO_HORAS * 3600_000);
    const r = await this.runs
      .createQueryBuilder()
      .update()
      .set({
        status: ProcessRunStatus.FAILED,
        error: 'El proceso se cortó sin terminar la corrida',
        finishedAt: () => 'GREATEST(now(), "started_at")',
      })
      .where('status = :s AND started_at < :corte', {
        s: ProcessRunStatus.RUNNING,
        corte,
      })
      .execute();
    return r.affected ?? 0;
  }

  @Cron('0 10 4 * * *', { timeZone: ZONA_ARGENTINA })
  @ConRegistro(ProcessName.PROCESS_RUN_PURGE)
  async purgar(ahora: Date = new Date()): Promise<{ purged: number }> {
    const dias = this.config.get<number>(
      'PROCESS_RUN_RETENTION_DAYS',
      RETENCION_POR_DEFECTO_DIAS,
    );
    const corte = new Date(ahora.getTime() - dias * 24 * 3600_000);
    // Se conserva la más nueva de cada (proceso, distribuidora): es el «último estado».
    const [, purged]: [unknown, number] = await this.runs.query(
      `DELETE FROM "process_run" r
        WHERE r."started_at" < $1
          AND EXISTS (
            SELECT 1 FROM "process_run" n
             WHERE n."process" = r."process"
               AND n."distributor_id" IS NOT DISTINCT FROM r."distributor_id"
               AND n."started_at" > r."started_at")`,
      [corte],
    );
    return { purged: Number(purged) };
  }
}
