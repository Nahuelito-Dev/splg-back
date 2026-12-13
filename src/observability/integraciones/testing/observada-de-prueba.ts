import type { DataSource } from 'typeorm';
import {
  COLUMNAS_DEL_BALDE,
  IntegracionObservada,
} from '../integracion-observada';

export interface LlamadaVolcada {
  integration: string;
  operation: string;
  distributorKey: string;
  calls: number;
  errors: number;
  timeouts: number;
  fallbacks: number;
  rejected: number;
}

export interface EventoGuardado {
  integration: string;
  operation: string;
  kind: string;
  distributorId: string | null;
  linked: boolean;
  outcome: string;
  httpStatus: number | null;
  refType: string | null;
  refId: string | null;
  error: string | null;
  responseExcerpt: string | null;
}

/**
 * Una `IntegracionObservada` real sobre una base de mentira, para probar que un
 * adaptador clasifica bien sin levantar nada: devuelve lo que se habría volcado
 * y los eventos que se habrían guardado.
 */
export function crearObservadaDePrueba() {
  const volcados: unknown[][] = [];
  const guardados: unknown[][] = [];
  const db = {
    query: (sql: string, valores: unknown[]): Promise<void> => {
      if (sql.includes('INSERT INTO "integration_call_minute"')) {
        volcados.push(valores);
      } else {
        guardados.push(valores);
      }
      return Promise.resolve();
    },
  };
  const obs = new IntegracionObservada(db as unknown as DataSource);

  return {
    obs,
    /** Lo que se vuelca ahora a `integration_call_minute`, una entrada por balde. */
    async llamadas(): Promise<LlamadaVolcada[]> {
      volcados.length = 0;
      await obs.volcar();
      return volcados.flatMap((v) => {
        const filas: LlamadaVolcada[] = [];
        for (let i = 0; i < v.length; i += COLUMNAS_DEL_BALDE) {
          filas.push({
            integration: v[i] as string,
            operation: v[i + 1] as string,
            distributorKey: v[i + 2] as string,
            calls: v[i + 4] as number,
            errors: v[i + 5] as number,
            timeouts: v[i + 6] as number,
            fallbacks: v[i + 7] as number,
            rejected: v[i + 8] as number,
          });
        }
        return filas;
      });
    },
    eventos(): EventoGuardado[] {
      return guardados.map((v) => ({
        integration: v[0] as string,
        operation: v[1] as string,
        kind: v[2] as string,
        distributorId: v[3] as string | null,
        linked: v[4] as boolean,
        outcome: v[5] as string,
        httpStatus: v[6] as number | null,
        refType: v[8] as string | null,
        refId: v[9] as string | null,
        error: v[10] as string | null,
        responseExcerpt: v[11] as string | null,
      }));
    },
  };
}
