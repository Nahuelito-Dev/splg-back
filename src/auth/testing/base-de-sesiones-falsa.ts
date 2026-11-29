import { DataSource, FindOperator } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { Customer } from '../../customer/entities/customer.entity';
import { Delivery } from '../../delivery/entities/delivery.entity';
import { UserSession } from '../sesion/entities/user-session.entity';

type Fila = Record<string, unknown>;

/**
 * Una base en memoria con lo justo para `SesionesService`: la tabla
 * `user_session` con su índice único parcial (una sola sesión abierta por
 * usuario, aplicación y dispositivo) y el token de push de clientes y
 * choferes. Reproduce la semántica de las operaciones de TypeORM que el
 * servicio usa, no su SQL: lo que corre contra Postgres se prueba con la API
 * levantada.
 *
 * `pg_advisory_xact_lock` es un cerrojo de verdad por clave, que se suelta al
 * terminar la transacción: una carrera entre dos transacciones se ordena igual
 * que en Postgres (y, sin el lock, se cruza).
 */
export class BaseDeSesionesFalsa {
  sesiones: UserSession[] = [];
  clientes: Array<{ userId: string; notificationToken: string | null }> = [];
  choferes: Array<{ userId: string; notificationToken: string | null }> = [];
  private siguiente = 1;

  /** Lo que hace el `INSERT … ON CONFLICT DO NOTHING` justo antes de insertar. */
  antesDeInsertar: (() => void) | null = null;
  /** Claves de los `pg_advisory_xact_lock` que se pidieron, en orden. */
  locksPedidos: string[] = [];
  private readonly cerrojos = new Map<string, Promise<void>>();

  get dataSource(): DataSource {
    return {
      transaction: async <T>(fn: (m: EntityManager) => Promise<T>) => {
        const soltar: Array<() => void> = [];
        const manager = {
          getRepository: () => this.repositorio(),
          update: (entidad: unknown, donde: Fila, cambios: Fila) =>
            Promise.resolve({
              affected: this.actualizar(this.tabla(entidad), donde, cambios),
            }),
          query: (sql: string, parametros: unknown[] = []) =>
            this.consulta(sql, parametros, soltar),
        };
        try {
          return await fn(manager as unknown as EntityManager);
        } finally {
          for (const s of soltar) s();
        }
      },
    } as unknown as DataSource;
  }

  private async consulta(
    sql: string,
    parametros: unknown[],
    soltar: Array<() => void>,
  ): Promise<unknown[]> {
    if (!sql.includes('pg_advisory_xact_lock')) {
      throw new Error(`Consulta que la base falsa no conoce: ${sql}`);
    }
    const clave = JSON.stringify(parametros);
    this.locksPedidos.push(clave);
    const anterior = this.cerrojos.get(clave) ?? Promise.resolve();
    let liberar!: () => void;
    const propio = new Promise<void>((r) => (liberar = r));
    const cola = anterior.then(() => propio);
    this.cerrojos.set(clave, cola);
    soltar.push(liberar);
    await anterior;
    return [];
  }

  abiertas(): UserSession[] {
    return this.sesiones.filter((s) => s.closedAt === null);
  }

  private tabla(entidad: unknown): Fila[] {
    if (entidad === UserSession) return this.sesiones as unknown as Fila[];
    if (entidad === Customer) return this.clientes;
    if (entidad === Delivery) return this.choferes;
    throw new Error('Tabla que la base falsa no conoce');
  }

  private actualizar(filas: Fila[], donde: Fila, cambios: Fila): number {
    const afectadas = filas.filter((f) => coincide(f, donde));
    for (const fila of afectadas) {
      for (const [clave, valor] of Object.entries(cambios)) {
        // `() => 'NULL'` es la forma de TypeORM de escribir un NULL literal.
        fila[clave] = typeof valor === 'function' ? null : valor;
      }
    }
    return afectadas.length;
  }

  private repositorio() {
    const filas = this.sesiones as unknown as Fila[];
    const buscar = (where: Fila, order?: Record<string, 'ASC' | 'DESC'>) => {
      const encontradas = filas.filter((f) => coincide(f, where));
      const [campo, sentido] = Object.entries(order ?? {})[0] ?? [];
      if (campo) {
        encontradas.sort((a, b) => {
          const va = valorOrdenable(a[campo]);
          const vb = valorOrdenable(b[campo]);
          const c = va < vb ? -1 : va > vb ? 1 : 0;
          return sentido === 'DESC' ? -c : c;
        });
      }
      return encontradas as unknown as UserSession[];
    };
    return {
      find: ({
        where,
        order,
      }: {
        where: Fila;
        order?: Record<string, 'ASC' | 'DESC'>;
      }) => Promise.resolve(buscar(where, order).map((s) => s)),
      findOne: ({
        where,
        order,
      }: {
        where: Fila;
        order?: Record<string, 'ASC' | 'DESC'>;
      }) => Promise.resolve(buscar(where, order)[0] ?? null),
      findOneByOrFail: (where: Fila) => {
        const fila = filas.find((f) => coincide(f, where));
        return fila
          ? Promise.resolve(fila as unknown as UserSession)
          : Promise.reject(new Error('no existe'));
      },
      save: (sesion: UserSession) => Promise.resolve(sesion),
      createQueryBuilder: () => {
        let valores: Fila = {};
        const constructor = {
          insert: () => constructor,
          values: (v: Fila) => {
            valores = v;
            return constructor;
          },
          orIgnore: () => constructor,
          returning: () => constructor,
          execute: () => {
            this.antesDeInsertar?.();
            this.antesDeInsertar = null;
            const duplicada = this.abiertas().some(
              (s) =>
                s.userId === valores.userId &&
                s.clientSource === valores.clientSource &&
                s.deviceId === valores.deviceId,
            );
            if (duplicada) return Promise.resolve({ raw: [] });
            // Un uuid, como el de Postgres: `X-Session-Id` sólo acepta uuids.
            const sessionId = `5e5104e0-0000-4000-8000-${String(this.siguiente++).padStart(12, '0')}`;
            this.sesiones.push({ ...valores, sessionId } as UserSession);
            return Promise.resolve({ raw: [{ session_id: sessionId }] });
          },
        };
        return constructor;
      },
    };
  }
}

function coincide(fila: Fila, donde: Fila): boolean {
  return Object.entries(donde).every(([clave, esperado]) =>
    cumple(fila[clave], esperado),
  );
}

/** `IsNull()`, `Not(…)`, `In([…])` o un valor exacto. */
function cumple(valor: unknown, esperado: unknown): boolean {
  if (!(esperado instanceof FindOperator)) return valor === esperado;
  const operador = esperado as FindOperator<unknown>;
  switch (operador.type) {
    case 'isNull':
      return valor === null || valor === undefined;
    case 'not':
      return !cumple(valor, operador.child ?? operador.value);
    case 'in':
      return (operador.value as unknown[]).includes(valor);
    default:
      throw new Error(`Operador que la base falsa no conoce: ${operador.type}`);
  }
}

function valorOrdenable(valor: unknown): number | string {
  if (valor instanceof Date) return valor.getTime();
  if (typeof valor === 'number' || typeof valor === 'string') return valor;
  return '';
}
