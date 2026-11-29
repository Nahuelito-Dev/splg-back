import { IsNull, type EntityManager } from 'typeorm';
import {
  MotivoDeCierreDeSesion,
  UserSession,
} from './entities/user-session.entity';

/**
 * Cierra las sesiones abiertas de una cuenta con el motivo dado. Va dentro de
 * la transacción de quien bloquea, da de baja o cambia la clave: si esa
 * transacción se revierte, las sesiones siguen abiertas. Devuelve cuántas cerró.
 *
 * Es una función y no un servicio: `UsersService` la usa y `SesionesService`
 * depende de `UsersService`.
 */
export async function cerrarSesionesDeLaCuenta(
  manager: EntityManager,
  userId: string,
  motivo: MotivoDeCierreDeSesion,
  ahora: Date = new Date(),
): Promise<number> {
  const { affected } = await manager.update(
    UserSession,
    { userId, closedAt: IsNull() },
    { closedAt: ahora, closeReason: motivo },
  );
  return affected ?? 0;
}

/**
 * Cierra las sesiones abiertas del personal (admins y choferes) de una
 * distribuidora que se da de baja. Los clientes no: son de la plataforma, no de
 * la empresa. Va dentro de la transacción de la baja.
 */
export async function cerrarSesionesDelPersonalDeLaEmpresa(
  manager: EntityManager,
  distributorId: string,
  ahora: Date = new Date(),
): Promise<void> {
  await manager.query(
    `UPDATE "user_session"
        SET "closed_at" = $1, "close_reason" = $2
      WHERE "closed_at" IS NULL
        AND "user_id" IN (
          SELECT "user_id" FROM "admin" WHERE "distributor_id" = $3
          UNION
          SELECT "user_id" FROM "delivery" WHERE "distributor_id" = $3
        )`,
    [ahora, MotivoDeCierreDeSesion.COMPANY_REMOVED, distributorId],
  );
}
