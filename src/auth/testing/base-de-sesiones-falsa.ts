import { DataSource, FindOperator } from 'typeorm';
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
 */
export class BaseDeSesionesFalsa {
  sesiones: UserSession[] = [];
  clientes: Array<{ userId: string; notificationToken: string | null }> = [];
  choferes: Array<{ userId: string; notificationToken: string | null }> = [];
  private siguiente = 1;

  /** Lo que hace el `INSERT … ON CONFLICT DO NOTHING` justo antes de insertar. */
  antesDeInsertar: (() => void) | null = null;

  get dataSource(): DataSource {
    const manager = {
      getRepository: () => this.repositorio(),
      update: (entidad: unknown, donde: Fila, cambios: Fila) =>
        Promise.resolve({
          affected: this.actualizar(this.tabla(entidad), donde, cambios),
        }),
    };
    return {
      transaction: <T>(fn: (m: typeof manager) => Promise<T>) => fn(manager),
    } as unknown as DataSource;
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
    return {
      findOne: ({ where }: { where: Fila }) =>
        Promise.resolve(
          (filas.find((f) => coincide(f, where)) as UserSession | undefined) ??
            null,
        ),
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
            const sessionId = `sesion-${this.siguiente++}`;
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
    esperado instanceof FindOperator
      ? fila[clave] === null || fila[clave] === undefined
      : fila[clave] === esperado,
  );
}
