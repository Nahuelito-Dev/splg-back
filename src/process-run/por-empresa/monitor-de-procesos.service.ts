import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { conCodigo } from '../../common/errors/con-codigo';
import {
  diaArgentino,
  ZONA_ARGENTINA,
} from '../../common/utils/dias-argentina';
import { ESQUEMAS, valoresPorOmision } from '../../distributor/process-config';
import {
  CATALOGO_DE_MODULOS,
  MODULOS_POR_PLAN,
  type ModuloKey,
} from '../../platform/modules/catalogo-de-modulos';
import { PausasDeProcesos } from '../control/pausas-de-procesos';
import {
  CATALOGO,
  periodoEsperadoSeg,
  ProcessHealth,
  ProcessName,
  RunTrigger,
  ProcessRunStatus,
} from '../domain/process-catalog';
import { proximaEsperada } from '../domain/process-health';
import {
  corridaManual,
  esPausable,
  moduloDelProceso,
  recorreEmpresas,
} from '../domain/process-operation';
import type {
  EstadoEnLaMatriz,
  ProcessCompaniesResponseDto,
  ProcessCompanyRowDto,
  ProcessDetailResponseDto,
  ProcessSeriesPointDto,
  ProcessSloDto,
  ProcessTrendPointDto,
  QueryProcessCompaniesDto,
  RunCompaniesResponseDto,
} from '../dto/process-monitor.dto';
import { ProcessRunService } from '../process-run.service';
import { ProcessCompanyStatus } from './entities/process-run-company.entity';

const DIA_MS = 24 * 3600_000;

/** Objetivos de SLO, fijos en el catálogo (D-O9). */
export const OBJETIVO_DE_EXITO = 0.99;
export const OBJETIVO_DE_PUNTUALIDAD = 0.98;
/** Una corrida falta a su ventana si la anterior arrancó hace más de esto, en períodos. */
const FACTOR_DE_HUECO = 1.5;

/** Lo que se mide de las corridas globales de un proceso en una ventana. */
export interface MedidaDeProceso {
  ok: number;
  failed: number;
  /** Ventanas del período sin corrida, entre la primera y la última. */
  missed: number;
  first: Date;
  last: Date;
}

interface FilaDeMedida {
  process: ProcessName;
  ok: number;
  failed: number;
  missed: number;
  first: Date;
  last: Date;
}

interface FilaDeDia {
  process: ProcessName;
  day: string;
  runs: number;
  ok: number;
  partial: number;
  failed: number;
  skipped: number;
  p95: string | number | null;
  max: number | null;
}

interface FilaDeMatriz {
  distributor_id: string;
  name: string;
  company_status: string;
  module_enabled: boolean | null;
  switch_raw: string | null;
  state: EstadoEnLaMatriz;
  last_status: ProcessCompanyStatus | null;
  last_run_at: Date | null;
  last_ok_at: Date | null;
  last_failure_at: Date | null;
  last_error: string | null;
  consecutive_failures: number | null;
  circuit_open_until: Date | null;
  pause_reason: string | null;
  pause_message: string | null;
  pause_until: Date | null;
  total: string;
}

const fecha = (v: Date | string | null): Date | null =>
  v === null ? null : new Date(v);

const redondear = (n: number): number => Math.round(n * 10_000) / 10_000;

/** Éxito, puntualidad y margen de fallas de una ventana (§8.1). */
export function sloDe(
  medida: MedidaDeProceso | undefined,
  proceso: ProcessName,
  desde: Date,
  ahora: Date,
): Pick<ProcessSloDto, 'budgetLeft'> & {
  success: number | null;
  punctuality: number | null;
} {
  if (!medida) return { success: null, punctuality: null, budgetLeft: null };
  const terminadas = medida.ok + medida.failed;
  const success = terminadas > 0 ? medida.ok / terminadas : null;
  const periodoMs = periodoEsperadoSeg(proceso) * 1000;
  const inicio = Math.max(desde.getTime(), medida.first.getTime());
  const esperadas = Math.max(
    1,
    Math.round((ahora.getTime() - inicio) / periodoMs),
  );
  // Las ventanas que faltan desde la última corrida hasta ahora también cuentan.
  const cola = (ahora.getTime() - medida.last.getTime()) / periodoMs;
  const faltantes =
    medida.missed + (cola > FACTOR_DE_HUECO ? Math.floor(cola) - 1 : 0);
  const punctuality = Math.max(0, 1 - Math.min(1, faltantes / esperadas));
  const permitidas = (1 - OBJETIVO_DE_EXITO) * terminadas;
  const budgetLeft =
    terminadas === 0
      ? null
      : medida.failed === 0
        ? 1
        : Math.max(0, 1 - medida.failed / Math.max(permitidas, 1e-9));
  return {
    success: success === null ? null : redondear(success),
    punctuality: redondear(punctuality),
    budgetLeft: budgetLeft === null ? null : redondear(budgetLeft),
  };
}

/** Los últimos `dias` días argentinos, del más viejo a hoy. */
export function ultimosDias(ahora: Date, dias: number): string[] {
  return Array.from({ length: dias }, (_, i) =>
    diaArgentino(new Date(ahora.getTime() - (dias - 1 - i) * DIA_MS)),
  );
}

/** Lo que el listado de procesos suma de control por proceso. */
export interface ControlPorProceso {
  pausados: ReadonlySet<ProcessName>;
  empresasEnPausa: ReadonlyMap<ProcessName, number>;
  circuitosAbiertos: ReadonlyMap<ProcessName, number>;
}

/**
 * Lecturas del monitoreo por proceso y por empresa (DISENO-OBSERVABILIDAD
 * §7.1): tendencias y SLO sobre `process_run`, la ficha de un proceso, la
 * matriz proceso × empresa (`process_company_state`) y las empresas de una
 * corrida (`process_run_company`). Cada lectura es una consulta agrupada: la
 * cantidad de consultas no crece con la cantidad de empresas.
 */
@Injectable()
export class MonitorDeProcesos {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly corridas: ProcessRunService,
    private readonly pausas: PausasDeProcesos,
  ) {}

  /** Éxito y puntualidad de las corridas globales desde `desde`, por proceso. */
  async medidas(
    desde: Date,
    proceso?: ProcessName,
  ): Promise<Map<ProcessName, MedidaDeProceso>> {
    const procesos = proceso ? [proceso] : Object.values(ProcessName);
    const valores: unknown[] = [desde];
    const periodos = procesos
      .map((p) => {
        valores.push(p, periodoEsperadoSeg(p));
        return `($${valores.length - 1}::text, $${valores.length}::int)`;
      })
      .join(', ');
    const filas = await this.dataSource.query<FilaDeMedida[]>(
      `/* plataforma:procesos-slo */
       WITH p("process", "period") AS (VALUES ${periodos}),
       r AS (
         SELECT r."process", r."status", r."started_at", p."period",
                EXTRACT(epoch FROM r."started_at" - LAG(r."started_at") OVER (
                  PARTITION BY r."process" ORDER BY r."started_at")) AS gap
           FROM "process_run" r
           JOIN p ON p."process" = r."process"::text
          WHERE r."started_at" >= $1 AND r."distributor_id" IS NULL
            AND r."trigger_source" <> 'webhook')
       SELECT "process",
              (COUNT(*) FILTER (WHERE "status" IN ('ok', 'partial')))::int AS ok,
              (COUNT(*) FILTER (WHERE "status" = 'failed'))::int AS failed,
              COALESCE(SUM(GREATEST(floor(gap / "period") - 1, 0))
                FILTER (WHERE gap > ${FACTOR_DE_HUECO} * "period"), 0)::int AS missed,
              MIN("started_at") AS first, MAX("started_at") AS last
         FROM r GROUP BY "process"`,
      valores,
    );
    return new Map(
      filas.map((f) => [
        f.process,
        {
          ok: Number(f.ok),
          failed: Number(f.failed),
          missed: Number(f.missed),
          first: new Date(f.first),
          last: new Date(f.last),
        },
      ]),
    );
  }

  /** Corridas globales por día argentino desde `desde`, por proceso. */
  async porDia(
    desde: Date,
    proceso?: ProcessName,
  ): Promise<Map<ProcessName, Map<string, FilaDeDia>>> {
    const filas = await this.dataSource.query<FilaDeDia[]>(
      `/* plataforma:procesos-por-dia */
       SELECT r."process",
              to_char(r."started_at" AT TIME ZONE '${ZONA_ARGENTINA}', 'YYYY-MM-DD') AS day,
              COUNT(*)::int AS runs,
              (COUNT(*) FILTER (WHERE r."status" = 'ok'))::int AS ok,
              (COUNT(*) FILTER (WHERE r."status" = 'partial'))::int AS partial,
              (COUNT(*) FILTER (WHERE r."status" = 'failed'))::int AS failed,
              (COUNT(*) FILTER (WHERE r."status" = 'skipped'))::int AS skipped,
              percentile_cont(0.95) WITHIN GROUP (ORDER BY r."duration_ms")
                FILTER (WHERE r."status" IN ('ok', 'partial', 'failed')) AS p95,
              MAX(r."duration_ms") FILTER (WHERE r."status" IN ('ok', 'partial', 'failed')) AS max
         FROM "process_run" r
        WHERE r."started_at" >= $1 AND r."distributor_id" IS NULL
          AND r."trigger_source" <> 'webhook'
          AND ($2::text IS NULL OR r."process"::text = $2)
        GROUP BY 1, 2`,
      [desde, proceso ?? null],
    );
    const mapa = new Map<ProcessName, Map<string, FilaDeDia>>();
    for (const f of filas) {
      if (!mapa.has(f.process)) mapa.set(f.process, new Map());
      mapa.get(f.process)?.set(f.day, f);
    }
    return mapa;
  }

  /** Pausas y cortacircuitos abiertos, por proceso (dos lecturas, cualquiera sea la cantidad de empresas). */
  async control(ahora: Date = new Date()): Promise<ControlPorProceso> {
    const [pausas, circuitos] = await Promise.all([
      this.pausas.vigentes(ahora),
      this.dataSource.query<Array<{ process: ProcessName; n: number }>>(
        `/* plataforma:procesos-circuitos */
         SELECT s."process", COUNT(*)::int AS n
           FROM "process_company_state" s
           JOIN "distributor" d ON d."distributor_id" = s."distributor_id" AND d."deletedAt" IS NULL
          WHERE s."circuit_open_until" > $1
          GROUP BY s."process"`,
        [ahora],
      ),
    ]);
    const empresasEnPausa = new Map<ProcessName, number>();
    const pausados = new Set<ProcessName>();
    for (const p of pausas) {
      if (p.distributorId === null) pausados.add(p.process);
      else
        empresasEnPausa.set(
          p.process,
          (empresasEnPausa.get(p.process) ?? 0) + 1,
        );
    }
    return {
      pausados,
      empresasEnPausa,
      circuitosAbiertos: new Map(
        circuitos.map((c) => [c.process, Number(c.n)]),
      ),
    };
  }

  /** La tendencia de 7 días (para el listado). */
  static tendencia(
    dias: readonly string[],
    porDia: Map<string, FilaDeDia> | undefined,
  ): ProcessTrendPointDto[] {
    return dias.map((day) => {
      const f = porDia?.get(day);
      return {
        day,
        ok: (f?.ok ?? 0) + (f?.partial ?? 0),
        failed: f?.failed ?? 0,
      };
    });
  }

  /** `GET /v3/platform/processes/:process`. */
  async ficha(
    proceso: ProcessName,
    ahora: Date = new Date(),
  ): Promise<ProcessDetailResponseDto> {
    const hace7 = new Date(ahora.getTime() - 7 * DIA_MS);
    const hace30 = new Date(ahora.getTime() - 30 * DIA_MS);
    const [estados, m7, m30, porDia, control, pausa, ultimas] =
      await Promise.all([
        this.corridas.estados(null, ahora),
        this.medidas(hace7, proceso),
        this.medidas(hace30, proceso),
        this.porDia(hace30, proceso),
        this.control(ahora),
        this.pausas.delProceso(proceso, ahora),
        this.corridas.listar({ process: proceso, limit: 20, offset: 0 }),
      ]);
    const global = estados.find(
      (e) => e.proceso === proceso && e.distributorId === null,
    );
    const s7 = sloDe(m7.get(proceso), proceso, hace7, ahora);
    const s30 = sloDe(m30.get(proceso), proceso, hace30, ahora);
    const dias = ultimosDias(ahora, 30);
    const delProceso = porDia.get(proceso);
    const series30d = dias.map((day): ProcessSeriesPointDto => {
      const f = delProceso?.get(day);
      return {
        day,
        runs: f?.runs ?? 0,
        ok: f?.ok ?? 0,
        partial: f?.partial ?? 0,
        failed: f?.failed ?? 0,
        skipped: f?.skipped ?? 0,
        p95Ms: f?.p95 == null ? null : Math.round(Number(f.p95)),
        maxMs: f?.max ?? null,
      };
    });
    const entrada = CATALOGO[proceso];
    return {
      process: proceso,
      title: entrada.title,
      module: entrada.module,
      moduleKey: moduloDelProceso(proceso),
      periodSeconds: entrada.periodSeconds,
      expectedEverySeconds: periodoEsperadoSeg(proceso),
      manualRun: corridaManual(proceso),
      pausable: esPausable(proceso),
      perCompany: recorreEmpresas(proceso),
      health: global?.salud ?? ProcessHealth.NEVER,
      lastRunAt: global?.ultima?.startedAt ?? null,
      lastOkAt: global?.ultimaBuena ?? null,
      nextExpectedAt: proximaDelCron(ultimas.items, proceso),
      control: pausa
        ? {
            process: proceso,
            distributorId: null,
            paused: true,
            reason: pausa.reason,
            publicMessage: pausa.publicMessage,
            until: pausa.until,
            updatedBy: pausa.updatedBy,
            updatedAt: pausa.updatedAt,
          }
        : null,
      pausedCompanies: control.empresasEnPausa.get(proceso) ?? 0,
      openCircuits: control.circuitosAbiertos.get(proceso) ?? 0,
      slo: {
        success7d: s7.success,
        punctuality7d: s7.punctuality,
        success30d: s30.success,
        punctuality30d: s30.punctuality,
        target: {
          success: OBJETIVO_DE_EXITO,
          punctuality: OBJETIVO_DE_PUNTUALIDAD,
        },
        budgetLeft: s7.budgetLeft,
      },
      series30d,
      lastRuns: ultimas.items,
      generatedAt: ahora,
    };
  }

  /**
   * `GET /v3/platform/processes/:process/companies`: una fila por empresa
   * vigente, con su estado en el proceso, su módulo, su pausa y su
   * cortacircuito. Una sola consulta.
   */
  async empresas(
    proceso: ProcessName,
    q: QueryProcessCompaniesDto,
    ahora: Date = new Date(),
  ): Promise<ProcessCompaniesResponseDto> {
    const modulo = moduloDelProceso(proceso);
    const llave = modulo ? CATALOGO_DE_MODULOS[modulo].llaveDeEmpresa : null;
    const procesoDeLaLlave = llave?.tipo === 'proceso' ? llave.proceso : null;
    const filas = await this.dataSource.query<FilaDeMatriz[]>(
      `/* plataforma:proceso-empresas */
       SELECT m.*, COUNT(*) OVER () AS total FROM (
         SELECT d."distributor_id", d."name", d."status"::text AS company_status,
                CASE WHEN $2::text IS NULL THEN NULL ELSE COALESCE(
                  (SELECT x."enabled" FROM "distributor_module" x
                    WHERE x."distributor_id" = d."distributor_id" AND x."module_key" = $2
                      AND x."enabled" IS NOT NULL
                      AND (x."expires_at" IS NULL OR x."expires_at" > $5)),
                  CASE WHEN jsonb_typeof(sub."plan_snapshot" -> 'modules') = 'array'
                       THEN (sub."plan_snapshot" -> 'modules') ? $2
                       ELSE $3::boolean END) END AS module_enabled,
                (SELECT mc."params" ->> 'enabled' FROM "module_config" mc
                  WHERE mc."distributor_id" = d."distributor_id" AND mc."module"::text = $4) AS switch_raw,
                CASE WHEN c."control_id" IS NOT NULL THEN 'paused'
                     WHEN s."circuit_open_until" > $5 THEN 'circuit_open'
                     WHEN s."last_status" IN ('ok', 'partial', 'failed', 'timeout') THEN s."last_status"::text
                     ELSE 'never' END AS state,
                CASE WHEN s."last_status" IN ('ok', 'partial', 'failed', 'timeout') THEN s."last_status" END AS last_status,
                CASE WHEN s."last_status" IN ('ok', 'partial', 'failed', 'timeout') THEN s."last_run_at" END AS last_run_at,
                s."last_ok_at", s."last_failure_at", s."last_error",
                s."consecutive_failures",
                CASE WHEN s."circuit_open_until" > $5 THEN s."circuit_open_until" END AS circuit_open_until,
                c."reason" AS pause_reason, c."public_message" AS pause_message, c."paused_until" AS pause_until
           FROM "distributor" d
           LEFT JOIN "process_company_state" s
                  ON s."distributor_id" = d."distributor_id" AND s."process"::text = $1
           LEFT JOIN "process_control" c
                  ON c."distributor_id" = d."distributor_id" AND c."process"::text = $1
                 AND c."deleted_at" IS NULL AND c."paused"
                 AND (c."paused_until" IS NULL OR c."paused_until" > $5)
           LEFT JOIN "distributor_subscription" sub ON sub."distributor_id" = d."distributor_id"
          WHERE d."deletedAt" IS NULL) m
        WHERE ($6::text IS NULL OR m.state = $6)
        ORDER BY CASE m.state WHEN 'failed' THEN 0 WHEN 'timeout' THEN 0 WHEN 'circuit_open' THEN 1
                              WHEN 'paused' THEN 2 WHEN 'partial' THEN 3 ELSE 4 END,
                 m."name", m."distributor_id"
        LIMIT $7 OFFSET $8`,
      [
        proceso,
        modulo,
        modulo ? MODULOS_POR_PLAN.full.includes(modulo) : false,
        procesoDeLaLlave,
        ahora,
        q.status ?? null,
        q.limit,
        q.offset,
      ],
    );
    const encendidoPorOmision = procesoDeLaLlave
      ? valoresPorOmision(ESQUEMAS[procesoDeLaLlave]).enabled === 1
      : null;
    const items = filas.map((f): ProcessCompanyRowDto => {
      return {
        distributorId: f.distributor_id,
        name: f.name,
        companyStatus: f.company_status,
        moduleEnabled: f.module_enabled,
        moduleOn: encendido(modulo, f.switch_raw, encendidoPorOmision),
        state: f.state,
        lastStatus: f.last_status,
        lastRunAt: fecha(f.last_run_at),
        lastOkAt: fecha(f.last_ok_at),
        lastFailureAt: fecha(f.last_failure_at),
        lastError: f.last_error,
        consecutiveFailures: Number(f.consecutive_failures ?? 0),
        circuitOpenUntil: fecha(f.circuit_open_until),
        pause: f.pause_reason
          ? {
              reason: f.pause_reason,
              publicMessage: f.pause_message,
              until: fecha(f.pause_until),
            }
          : null,
      };
    });
    return {
      items,
      total: filas[0] ? Number(filas[0].total) : 0,
      generatedAt: ahora,
    };
  }

  /** `GET /v3/process-runs/:runId/companies`. 404 `PROCESS_RUN_NOT_FOUND` si la corrida no existe. */
  async empresasDeLaCorrida(
    runId: string,
    status?: ProcessCompanyStatus,
  ): Promise<RunCompaniesResponseDto> {
    const corrida = await this.dataSource.query<
      Array<{ status: ProcessRunStatus }>
    >(`SELECT "status" FROM "process_run" WHERE "run_id" = $1`, [runId]);
    if (!corrida[0]) {
      throw conCodigo(
        NotFoundException,
        404,
        'No existe esa corrida (o ya se depuró por antigüedad)',
        'PROCESS_RUN_NOT_FOUND',
      );
    }
    const filas = await this.dataSource.query<
      Array<{
        distributor_id: string;
        name: string | null;
        status: ProcessCompanyStatus;
        started_at: Date;
        duration_ms: number | null;
        counters: Record<string, number>;
        error: string | null;
        error_fingerprint: string | null;
      }>
    >(
      `/* plataforma:corrida-empresas */
       SELECT c."distributor_id", d."name", c."status", c."started_at", c."duration_ms",
              c."counters", c."error", c."error_fingerprint"
         FROM "process_run_company" c
         LEFT JOIN "distributor" d ON d."distributor_id" = c."distributor_id"
        WHERE c."run_id" = $1 AND ($2::text IS NULL OR c."status"::text = $2)
        ORDER BY CASE c."status" WHEN 'failed' THEN 0 WHEN 'timeout' THEN 0 WHEN 'circuit_open' THEN 1
                                 WHEN 'paused' THEN 2 WHEN 'locked' THEN 3 WHEN 'partial' THEN 4 ELSE 5 END,
                 d."name", c."distributor_id"`,
      [runId, status ?? null],
    );
    return {
      runId,
      status: corrida[0].status,
      items: filas.map((f) => ({
        distributorId: f.distributor_id,
        name: f.name,
        status: f.status,
        startedAt: new Date(f.started_at),
        durationMs: f.duration_ms,
        counters: f.counters,
        error: f.error,
        errorFingerprint: f.error_fingerprint,
      })),
    };
  }
}

/** El interruptor de la empresa para el módulo del proceso (`null` si no tiene). */
function encendido(
  modulo: ModuloKey | null,
  crudo: string | null,
  porOmision: boolean | null,
): boolean | null {
  if (!modulo || porOmision === null) return null;
  if (crudo === null) return porOmision;
  return crudo === '1' || crudo === 'true';
}

/**
 * La próxima corrida programada sale de la última del cron: una manual o una
 * adelantada por un webhook no corren el horario. Sin corrida del cron entre
 * las últimas, no se promete nada.
 */
function proximaDelCron(
  ultimas: ReadonlyArray<{ trigger: RunTrigger; startedAt: Date }>,
  proceso: ProcessName,
): Date | null {
  const delCron = ultimas.find((c) => c.trigger === RunTrigger.CRON);
  return delCron ? proximaEsperada(delCron.startedAt, proceso) : null;
}
