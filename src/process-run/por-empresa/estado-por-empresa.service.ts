import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { errorMessage } from '../../common/errors/error-message';
import { huellaDeError } from '../../observability/errores/huella-de-error';
import { ProcessName } from '../domain/process-catalog';
import type { FilaPorEmpresa } from '../process-run.context';

/** Lo que se guarda de una corrida, por empresa. */
export interface LotePorEmpresa {
  proceso: ProcessName;
  /** La corrida registrada; `null` si el tic no se registró (muestreo). */
  runId: string | null;
  /** Filas para `process_run_company` (necesitan `runId`). */
  historial: readonly FilaPorEmpresa[];
  /** Filas que actualizan `process_company_state`. */
  estado: readonly FilaPorEmpresa[];
}

const ESTADOS_DE_FALLA = new Set(['failed', 'timeout']);

/**
 * Estados de un tic en que el proceso no corrió para la empresa: no pisan el
 * resultado ni la hora de su última corrida (sólo el espejo del cortacircuito).
 */
const SIN_CORRER = `'locked', 'paused', 'circuit_open'`;

/** De dos anotaciones de la misma empresa en una corrida queda la falla, o la última. */
export function unaPorEmpresa(
  filas: readonly FilaPorEmpresa[],
): FilaPorEmpresa[] {
  const porEmpresa = new Map<string, FilaPorEmpresa>();
  for (const fila of filas) {
    const previa = porEmpresa.get(fila.distributorId);
    if (
      previa &&
      ESTADOS_DE_FALLA.has(previa.estado) &&
      !ESTADOS_DE_FALLA.has(fila.estado)
    ) {
      continue;
    }
    porEmpresa.set(fila.distributorId, fila);
  }
  return [...porEmpresa.values()];
}

/**
 * Guarda lo que pasó con cada empresa en una corrida (DISENO-OBSERVABILIDAD
 * §4.1): el historial (`process_run_company`) y el estado vigente
 * (`process_company_state`, con las fallas seguidas y el espejo del
 * cortacircuito). El estado vigente guarda el resultado de la última vez que
 * el proceso corrió para la empresa: un tic en pausa, con el cortacircuito
 * abierto o con la empresa ocupada no lo cambia. Tampoco lo cambia un tic
 * más viejo que la última corrida guardada (`last_run_at`): una corrida que
 * se publica tarde, por la cola o desde otra instancia, no hace retroceder el
 * estado de una más nueva.
 *
 * Es telemetría y nunca frena ni rompe al proceso (riesgos R1 y R2):
 *  - `publicar` no espera: encola y vuelve. La escritura sale después, fuera
 *    del camino del proceso.
 *  - La cola está acotada: llena, se descarta lo más viejo (y se avisa en el log).
 *  - Cada lote se escribe con un plazo en la base (`PLAZO_MS`); si la base no
 *    responde o falla, queda un `warn` y se sigue.
 */
@Injectable()
export class EstadoPorEmpresaService {
  static readonly PLAZO_MS = 500;
  static readonly COLA_MAXIMA = 200;

  private readonly logger = new Logger(EstadoPorEmpresaService.name);
  private readonly cola: LotePorEmpresa[] = [];
  private vaciando: Promise<void> | null = null;

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  publicar(lote: LotePorEmpresa): void {
    if (lote.historial.length === 0 && lote.estado.length === 0) return;
    if (this.cola.length >= EstadoPorEmpresaService.COLA_MAXIMA) {
      this.cola.shift();
      this.logger.warn(
        'Cola de telemetría por empresa llena: se descarta el lote más viejo',
      );
    }
    this.cola.push(lote);
    if (!this.vaciando) {
      this.vaciando = new Promise<void>((listo) => {
        setImmediate(() => {
          void this.vaciar().finally(() => {
            this.vaciando = null;
            listo();
          });
        });
      });
    }
  }

  /** Espera a que se escriba lo encolado (pruebas y cierre de la app). */
  async alDia(): Promise<void> {
    while (this.vaciando) await this.vaciando;
  }

  private async vaciar(): Promise<void> {
    for (;;) {
      const lote = this.cola.shift();
      if (!lote) return;
      try {
        await this.guardar(lote);
      } catch (error) {
        this.logger.warn(
          `No se pudo guardar el estado por empresa de ${lote.proceso}: ${errorMessage(error)}`,
        );
      }
    }
  }

  private async guardar(lote: LotePorEmpresa): Promise<void> {
    const historial = lote.runId ? unaPorEmpresa(lote.historial) : [];
    const estado = unaPorEmpresa(lote.estado);
    await this.dataSource.transaction(async (manager) => {
      await manager.query(
        `SET LOCAL statement_timeout = ${EstadoPorEmpresaService.PLAZO_MS}`,
      );
      if (historial.length > 0) {
        const valores: unknown[] = [];
        const tuplas = historial.map((f) => {
          const n = valores.length;
          valores.push(
            lote.runId,
            f.distributorId,
            lote.proceso,
            f.startedAt,
            f.durationMs,
            f.estado,
            JSON.stringify(f.counters),
            f.error,
            f.error
              ? huellaDeError({
                  origen: 'process',
                  donde: lote.proceso,
                  mensaje: f.error,
                })
              : null,
          );
          return `($${n + 1}, $${n + 2}, $${n + 3}, $${n + 4}, $${n + 5}, $${n + 6}, $${n + 7}::jsonb, $${n + 8}, $${n + 9})`;
        });
        await manager.query(
          `INSERT INTO "process_run_company"
             ("run_id", "distributor_id", "process", "started_at", "duration_ms", "status", "counters", "error", "error_fingerprint")
           VALUES ${tuplas.join(', ')}
           ON CONFLICT ("run_id", "distributor_id") DO NOTHING`,
          valores,
        );
      }
      if (estado.length > 0) {
        const valores: unknown[] = [];
        const tuplas = estado.map((f) => {
          const n = valores.length;
          const bien = f.estado === 'ok' || f.estado === 'partial';
          const falla = ESTADOS_DE_FALLA.has(f.estado);
          valores.push(
            lote.proceso,
            f.distributorId,
            f.estado,
            f.startedAt,
            bien ? f.startedAt : null,
            falla ? f.startedAt : null,
            f.error,
            falla ? 1 : 0,
            f.circuitOpenUntil,
            f.actividad ? f.startedAt : null,
            f.actividad ? JSON.stringify(f.counters) : null,
          );
          return `($${n + 1}, $${n + 2}, $${n + 3}, $${n + 4}, $${n + 5}, $${n + 6}, $${n + 7}, $${n + 8}, $${n + 9}, $${n + 10}, $${n + 11}::jsonb, now())`;
        });
        await manager.query(
          `INSERT INTO "process_company_state" AS s
             ("process", "distributor_id", "last_status", "last_run_at", "last_ok_at", "last_failure_at",
              "last_error", "consecutive_failures", "circuit_open_until", "last_activity_at", "last_activity_counters", "updated_at")
           VALUES ${tuplas.join(', ')}
           ON CONFLICT ("process", "distributor_id") DO UPDATE SET
             "last_status" = CASE
               WHEN EXCLUDED."last_status" IN (${SIN_CORRER}) THEN s."last_status"
               ELSE EXCLUDED."last_status" END,
             "last_run_at" = CASE
               WHEN EXCLUDED."last_status" IN (${SIN_CORRER}) THEN s."last_run_at"
               ELSE EXCLUDED."last_run_at" END,
             "last_ok_at" = COALESCE(EXCLUDED."last_ok_at", s."last_ok_at"),
             "last_failure_at" = COALESCE(EXCLUDED."last_failure_at", s."last_failure_at"),
             "last_error" = CASE
               WHEN EXCLUDED."last_status" IN ('ok', 'partial') THEN NULL
               ELSE COALESCE(EXCLUDED."last_error", s."last_error") END,
             "consecutive_failures" = CASE
               WHEN EXCLUDED."last_status" IN ('failed', 'timeout') THEN s."consecutive_failures" + 1
               WHEN EXCLUDED."last_status" IN ('ok', 'partial') THEN 0
               ELSE s."consecutive_failures" END,
             "circuit_open_until" = CASE
               WHEN EXCLUDED."last_status" IN ('ok', 'partial') THEN NULL
               WHEN EXCLUDED."last_status" IN ('failed', 'timeout', 'circuit_open') THEN EXCLUDED."circuit_open_until"
               ELSE s."circuit_open_until" END,
             "last_activity_at" = COALESCE(EXCLUDED."last_activity_at", s."last_activity_at"),
             "last_activity_counters" = COALESCE(EXCLUDED."last_activity_counters", s."last_activity_counters"),
             "updated_at" = now()
           WHERE EXCLUDED."last_run_at" >= s."last_run_at"`,
          valores,
        );
      }
    });
  }

  /** El cortacircuito de la empresa se cerró a mano: se limpia el espejo. */
  async cerrarCircuito(
    proceso: ProcessName,
    distributorId: string,
  ): Promise<void> {
    await this.dataSource.query(
      `UPDATE "process_company_state"
          SET "circuit_open_until" = NULL, "consecutive_failures" = 0, "updated_at" = now()
        WHERE "process" = $1 AND "distributor_id" = $2`,
      [proceso, distributorId],
    );
  }
}
