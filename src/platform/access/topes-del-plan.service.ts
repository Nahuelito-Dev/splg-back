import { ConflictException, Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { RoleType } from '../../common/constants/role-type.enum';
import { CODIGOS_DE_ERROR, conCodigo } from '../../common/errors/con-codigo';
import { AccesoDeLaEmpresa } from './acceso-de-la-empresa.service';

/** Los perfiles de acceso que el plan limita: choferes y administradores de la empresa. */
export type RolConTope = RoleType.DELIVERY | RoleType.ADMIN;

const ETIQUETA: Record<RolConTope, { clave: string; plural: string }> = {
  [RoleType.DELIVERY]: { clave: 'maxDrivers', plural: 'choferes' },
  [RoleType.ADMIN]: { clave: 'maxAdmins', plural: 'administradores' },
};

/**
 * Topes del plan de la empresa sobre sus cuentas de acceso (`maxDrivers` y
 * `maxAdmins`; `null` es sin tope). Lo llama toda operación que suma una
 * cuenta activa a la empresa —el alta de un usuario, la cuenta de un empleado
 * y restaurar una baja— DENTRO de su transacción: toma
 * `pg_advisory_xact_lock` por empresa y recién después cuenta, así dos altas
 * simultáneas con un solo lugar libre se serializan y una responde 409.
 *
 * Cuenta las cuentas activas (sin baja). Lectura cruda de `delivery`, `admin`
 * y `user`, la misma excepción documentada de `common/tenancy/pertenencia.ts`:
 * esos módulos dependen de la plataforma, no al revés.
 */
@Injectable()
export class TopesDelPlanService {
  constructor(private readonly acceso: AccesoDeLaEmpresa) {}

  /**
   * 409 `PLAN_LIMIT_REACHED` si la empresa ya tiene tantos choferes o
   * administradores activos como permite su plan. Si no, no hace nada: el
   * lugar queda reservado mientras la transacción no termine, porque el lock
   * se libera recién al confirmarla o revertirla.
   */
  async asegurarLugar(
    manager: EntityManager,
    distributorId: string,
    rol: RolConTope,
  ): Promise<void> {
    const { clave, plural } = ETIQUETA[rol];
    await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `plan-tope:${distributorId}:${rol}`,
    ]);
    // Sin caché: un tope que cambió hace segundos tiene que regir ya.
    const { limites } = await this.acceso.calcular(distributorId);
    const tope = limites[clave as 'maxDrivers' | 'maxAdmins'];
    if (tope === null) return;
    const activos = await this.contarActivos(manager, distributorId, rol);
    if (activos >= tope) {
      throw conCodigo(
        ConflictException,
        409,
        `La distribuidora ya tiene el máximo de ${plural} que permite su plan (${tope}). Dá de baja a uno o pedí ampliar el plan.`,
        CODIGOS_DE_ERROR.PLAN_LIMIT_REACHED,
      );
    }
  }

  private async contarActivos(
    manager: EntityManager,
    distributorId: string,
    rol: RolConTope,
  ): Promise<number> {
    const filas: { n: string }[] =
      rol === RoleType.DELIVERY
        ? await manager.query(
            `SELECT count(*) AS n FROM delivery d
               JOIN "user" u ON u.user_id = d.user_id AND u."deletedAt" IS NULL
              WHERE d.distributor_id = $1 AND d."deletedAt" IS NULL`,
            [distributorId],
          )
        : await manager.query(
            `SELECT count(*) AS n FROM admin a
               JOIN "user" u ON u.user_id = a.user_id AND u."deletedAt" IS NULL
               JOIN role r ON r.role_id = u.role_id AND r.type = $2
              WHERE a.distributor_id = $1`,
            [distributorId, RoleType.ADMIN],
          );
    return Number(filas[0]?.n ?? 0);
  }
}
