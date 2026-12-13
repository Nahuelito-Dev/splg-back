import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { diaArgentino } from '../../common/utils/dias-argentina';
import { ConfigurableProcess } from '../../distributor/entities/module-config.entity';
import { ProcessConfigService } from '../../distributor/process-config.service';
import {
  PausasDeProcesos,
  type PausaVigente,
} from '../../process-run/control/pausas-de-procesos';
import { ProcessName } from '../../process-run/domain/process-catalog';
import {
  MODULO_DEL_PROCESO,
  PROCESO_PRINCIPAL_DEL_MODULO,
  recorreEmpresas,
  resumenParaLaEmpresa,
} from '../../process-run/domain/process-operation';
import type { ModuloKey } from './catalogo-de-modulos';
import type {
  ModuleOperationDto,
  ModuleOperationHealth,
  ModuleStatusDto,
} from './dto/modules.dto';

interface FilaDeEstado {
  process: ProcessName;
  last_status: string;
  last_run_at: Date;
  last_ok_at: Date | null;
  circuit_open_until: Date | null;
  last_activity_at: Date | null;
  last_activity_counters: Record<string, number> | null;
}

/** Lo que se lee una vez por empresa para armar el estado de todos sus módulos. */
export interface LecturaDeEstado {
  distributorId: string;
  ahora: Date;
  estados: ReadonlyMap<ProcessName, FilaDeEstado>;
  pausas: readonly PausaVigente[];
}

/** De peor a mejor: la salud del módulo es la peor de sus procesos. */
const GRAVEDAD: readonly ModuleOperationHealth[] = [
  'failed',
  'circuit_open',
  'paused',
  'partial',
  'ok',
  'never',
];

/** Los módulos cuyo proceso corre una vez por día, y el parámetro con su hora. */
const HORA_DE_CORRIDA: Readonly<
  Partial<
    Record<
      ModuloKey,
      {
        proceso:
          | ConfigurableProcess.REPURCHASE
          | ConfigurableProcess.CYLINDER_RECOVERY
          | ConfigurableProcess.FLEET_PLANNER;
        campo: string;
      }
    >
  >
> = {
  repurchase: { proceso: ConfigurableProcess.REPURCHASE, campo: 'runHour' },
  cylinder_recovery: {
    proceso: ConfigurableProcess.CYLINDER_RECOVERY,
    campo: 'runHour',
  },
  fleet_planner: {
    proceso: ConfigurableProcess.FLEET_PLANNER,
    campo: 'cronHour',
  },
};

const DIA_MS = 24 * 3600_000;

/** Los procesos de un módulo que recorren las empresas (los que tienen estado por empresa). */
export function procesosDelModulo(modulo: ModuloKey): ProcessName[] {
  return (Object.keys(MODULO_DEL_PROCESO) as ProcessName[]).filter(
    (p) => MODULO_DEL_PROCESO[p] === modulo && recorreEmpresas(p),
  );
}

/**
 * El estado de los módulos de una empresa según sus procesos automáticos
 * (DISENO-OBSERVABILIDAD §7.2 y §7.8):
 *  - `operacion`: lo que ve la plataforma (salud técnica por proceso).
 *  - `estado`: lo que ve la propia empresa, en lenguaje de negocio. Nunca
 *    lleva errores, ids de corridas ni de trazas, instancias, duraciones,
 *    nombres de procesos ni el motivo interno de una pausa.
 *
 * Todo sale de una lectura por empresa (`leer`): el estado vigente de sus
 * procesos y las pausas. Lo de otra empresa no entra en la consulta.
 */
@Injectable()
export class EstadoDeLosModulos {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly pausas: PausasDeProcesos,
    private readonly procesos: ProcessConfigService,
  ) {}

  async leer(
    distributorId: string,
    ahora: Date = new Date(),
  ): Promise<LecturaDeEstado> {
    const [filas, pausas] = await Promise.all([
      this.dataSource.query<FilaDeEstado[]>(
        `SELECT "process", "last_status"::text AS last_status,
                CASE WHEN "last_status" IN ('ok', 'partial', 'failed', 'timeout') THEN "last_run_at" END AS last_run_at,
                "last_ok_at",
                "circuit_open_until", "last_activity_at", "last_activity_counters"
           FROM "process_company_state" WHERE "distributor_id" = $1`,
        [distributorId],
      ),
      this.pausas.vigentes(ahora),
    ]);
    return {
      distributorId,
      ahora,
      estados: new Map(filas.map((f) => [f.process, f])),
      pausas: pausas.filter(
        (p) => p.distributorId === null || p.distributorId === distributorId,
      ),
    };
  }

  /** La pausa que frena ese proceso para la empresa: la suya o la del proceso entero. */
  private pausaDe(
    lectura: LecturaDeEstado,
    proceso: ProcessName,
  ): PausaVigente | null {
    const delProceso = lectura.pausas.filter((p) => p.process === proceso);
    return (
      delProceso.find((p) => p.distributorId === lectura.distributorId) ??
      delProceso.find((p) => p.distributorId === null) ??
      null
    );
  }

  private saludDe(
    lectura: LecturaDeEstado,
    proceso: ProcessName,
  ): ModuleOperationHealth {
    if (this.pausaDe(lectura, proceso)) return 'paused';
    const fila = lectura.estados.get(proceso);
    if (!fila) return 'never';
    if (
      fila.circuit_open_until &&
      new Date(fila.circuit_open_until).getTime() > lectura.ahora.getTime()
    ) {
      return 'circuit_open';
    }
    if (fila.last_status === 'failed' || fila.last_status === 'timeout') {
      return 'failed';
    }
    if (fila.last_status === 'partial') return 'partial';
    // Sin una corrida de verdad todavía (sólo tics en pausa u ocupada).
    return fila.last_status === 'ok' ? 'ok' : 'never';
  }

  /** Para la plataforma; `null` si el módulo no tiene procesos por empresa. */
  operacion(
    lectura: LecturaDeEstado,
    modulo: ModuloKey,
  ): ModuleOperationDto | null {
    const procesos = procesosDelModulo(modulo);
    if (procesos.length === 0) return null;
    const porProceso = procesos.map((process) => ({
      process,
      health: this.saludDe(lectura, process),
    }));
    const filas = procesos.flatMap((p) => lectura.estados.get(p) ?? []);
    const ultima = (campo: 'last_run_at' | 'last_ok_at'): string | null => {
      const fechas = filas.flatMap((f) =>
        f[campo] ? [new Date(f[campo])] : [],
      );
      if (fechas.length === 0) return null;
      return new Date(
        Math.max(...fechas.map((d) => d.getTime())),
      ).toISOString();
    };
    return {
      health:
        GRAVEDAD.find((g) => porProceso.some((p) => p.health === g)) ?? 'never',
      lastRunAt: ultima('last_run_at'),
      lastOkAt: ultima('last_ok_at'),
      processes: porProceso,
    };
  }

  /** Para la propia empresa (§7.8). */
  async estado(
    lectura: LecturaDeEstado,
    modulo: { key: ModuloKey; enabled: boolean; companySwitch: boolean | null },
  ): Promise<ModuleStatusDto> {
    const sinActividad = { lastActivity: null, nextAt: null, message: null };
    if (!modulo.enabled) return { state: 'not_in_plan', ...sinActividad };
    if (modulo.companySwitch === false)
      return { state: 'off', ...sinActividad };
    const principal = PROCESO_PRINCIPAL_DEL_MODULO[modulo.key] ?? null;
    if (!principal) return { state: 'working', ...sinActividad };
    const fila = lectura.estados.get(principal);
    const lastActivity = fila?.last_activity_at
      ? {
          at: new Date(fila.last_activity_at).toISOString(),
          summary: resumenParaLaEmpresa(principal, fila.last_activity_counters),
        }
      : null;
    const pausa = this.pausaDe(lectura, principal);
    if (pausa) {
      return {
        state: 'paused',
        lastActivity,
        nextAt: null,
        message: pausa.publicMessage,
      };
    }
    return {
      state: 'working',
      lastActivity,
      nextAt: await this.proxima(lectura, modulo.key, fila?.last_activity_at),
      message: null,
    };
  }

  /**
   * Cuándo vuelve a correr, sólo para los módulos de una vez por día: hoy a su
   * hora si todavía no llegó y hoy no corrió; si no, mañana a su hora.
   */
  private async proxima(
    lectura: LecturaDeEstado,
    modulo: ModuloKey,
    ultimaActividad: Date | null | undefined,
  ): Promise<string | null> {
    const diaria = HORA_DE_CORRIDA[modulo];
    if (!diaria) return null;
    const params = await this.procesos.obtener(
      lectura.distributorId,
      diaria.proceso,
    );
    const hora = params[diaria.campo];
    if (!Number.isInteger(hora) || hora < 0 || hora > 23) return null;
    const hoy = diaArgentino(lectura.ahora);
    const aLaHora = (dia: string): Date =>
      new Date(`${dia}T${String(hora).padStart(2, '0')}:00:00-03:00`);
    const corrioHoy =
      ultimaActividad != null &&
      diaArgentino(new Date(ultimaActividad)) === hoy;
    if (!corrioHoy && aLaHora(hoy).getTime() > lectura.ahora.getTime()) {
      return aLaHora(hoy).toISOString();
    }
    return aLaHora(
      diaArgentino(new Date(lectura.ahora.getTime() + DIA_MS)),
    ).toISOString();
  }
}
