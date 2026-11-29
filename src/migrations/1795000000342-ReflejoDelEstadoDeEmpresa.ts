import { MigrationInterface, QueryRunner } from 'typeorm';
import { AuditActionTypeId } from '../audit/entities/audit-action-type.entity';
import { AuditoriaDeDatos } from '../audit/data/auditoria-de-datos';
import { MOTIVO_DE_LA_RECONCILIACION } from './1795000000340-EstadosDeEmpresa';

/** Motivo de las filas que deja esta reconciliación. */
export const MOTIVO_DE_LA_RECONCILIACION_342 =
  'Migración: la empresa estaba suspendida en la ficha y no en la suscripción';

interface FilaSinAsiento {
  id: string;
  distributor_id: string;
  previous_status: string;
  new_status: string;
  reason: string;
  actor_name: string;
}

/**
 * Las dos columnas de estado quedan iguales en los dos sentidos. Manda la
 * suscripción (D-P2); `distributor.status` es su reflejo. Idempotente: corrida
 * dos veces, la segunda no encuentra nada.
 *
 *  1. Asiento de auditoría de las filas de historial que dejó la 340: se
 *     insertaron antes de que la 341 instalara el trigger de la tabla. Se
 *     asientan como «Alta», sin usuario (sistema), una sola vez por fila.
 *  2. Ficha suspendida y suscripción no (lo que el ABM viejo escribió después
 *     de la 340, hasta que se despliegue el cambio): la suscripción pasa a
 *     `suspended` con su fila de historial (ya la audita el trigger). Gana
 *     la suspensión: nada se reactiva solo.
 *  3. Suscripción suspendida y ficha activa: la ficha pasa a `suspended`
 *     (auditado por el trigger de `distributor`).
 *
 * `down` no deshace datos: devolver una ficha o una suscripción a «activa»
 * reactivaría una empresa sin motivo ni historial, y volvería a dejar las
 * dos columnas distintas. No hay esquema que revertir.
 */
export class ReflejoDelEstadoDeEmpresa1795000000342
  implements MigrationInterface
{
  name = 'ReflejoDelEstadoDeEmpresa1795000000342';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const sinAsiento = (await queryRunner.query(
      `SELECT h."company_status_history_id" AS id, h."distributor_id",
              h."previous_status", h."new_status", h."reason", h."actor_name"
         FROM "company_status_history" h
        WHERE h."actor_user_id" IS NULL AND h."reason" = $1
          AND NOT EXISTS (
            SELECT 1 FROM "audit" a
             WHERE a."entity" = 'CompanyStatusHistory'
               AND a."record_id" = h."company_status_history_id"::text)`,
      [MOTIVO_DE_LA_RECONCILIACION],
    )) as FilaSinAsiento[];
    for (const f of sinAsiento) {
      await AuditoriaDeDatos.registrar(queryRunner.manager, {
        actionTypeId: AuditActionTypeId.CREATE,
        entity: 'CompanyStatusHistory',
        recordId: f.id,
        distributorId: f.distributor_id,
        details: [
          {
            field: 'previousStatus',
            oldValue: null,
            newValue: f.previous_status,
          },
          { field: 'newStatus', oldValue: null, newValue: f.new_status },
          { field: 'reason', oldValue: null, newValue: f.reason },
          { field: 'actorName', oldValue: null, newValue: f.actor_name },
        ],
      });
    }

    await queryRunner.query(
      `WITH "aSuspender" AS (
         SELECT s."distributor_id", s."status"::text AS "anterior"
           FROM "distributor_subscription" s
           JOIN "distributor" d ON d."distributor_id" = s."distributor_id"
          WHERE d."status"::text = 'suspended' AND s."status"::text <> 'suspended'
          FOR UPDATE OF s
       ), "suspendidas" AS (
         UPDATE "distributor_subscription" s
            SET "status" = 'suspended', "updated_at" = now()
           FROM "aSuspender" a
          WHERE s."distributor_id" = a."distributor_id"
         RETURNING s."distributor_id"
       )
       INSERT INTO "company_status_history"
              ("distributor_id", "previous_status", "new_status", "reason", "actor_user_id", "actor_name")
       SELECT a."distributor_id", a."anterior", 'suspended', $1, NULL, 'Migración de datos'
         FROM "aSuspender" a
         JOIN "suspendidas" x ON x."distributor_id" = a."distributor_id"`,
      [MOTIVO_DE_LA_RECONCILIACION_342],
    );

    await queryRunner.query(
      `UPDATE "distributor" d
          SET "status" = 'suspended', "updatedAt" = now()
         FROM "distributor_subscription" s
        WHERE s."distributor_id" = d."distributor_id"
          AND s."status"::text = 'suspended'
          AND d."status"::text <> 'suspended'`,
    );
  }

  public async down(): Promise<void> {
    // Ver la clase: reconciliar no se deshace.
  }
}
