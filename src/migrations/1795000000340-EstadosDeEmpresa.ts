import { MigrationInterface, QueryRunner } from 'typeorm';

/** Motivo de las filas que deja la reconciliación (sin actor: la escribe la migración). */
export const MOTIVO_DE_LA_RECONCILIACION =
  'Migración: la empresa ya estaba suspendida antes del historial de estados';

/**
 * Historial de estados de la empresa (`company_status_history`) y
 * reconciliación de las dos fuentes de estado.
 *
 * El punto de verdad es `distributor_subscription.status` (D-P2: «en prueba»
 * vive en la suscripción); `distributor.status` queda como reflejo que escribe
 * la misma transacción (`CompanyStatusService`). Las empresas que hoy están
 * suspendidas por `distributor.status` (el ABM viejo) pasan a tener la
 * suscripción suspendida, con una fila de historial «migración» (sin actor).
 *
 *  - `CHK_company_status_history_reason`: el motivo, como el DTO (5 a 500 sin
 *    los espacios de las puntas).
 *  - `CHK_company_status_history_new`: sólo los estados de la máquina; el
 *    anterior admite cualquiera de la suscripción.
 *  - FK a la empresa y al actor `RESTRICT`: el historial no se borra.
 *
 * Escrita a mano con los mismos nombres que declara la entidad (el e2e
 * `migraciones-sin-diff` lo controla). El mapa de auditoría va en la 341.
 */
export class EstadosDeEmpresa1795000000340 implements MigrationInterface {
  name = 'EstadosDeEmpresa1795000000340';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "company_status_history" ("company_status_history_id" uuid NOT NULL DEFAULT uuid_generate_v4(), "distributor_id" uuid NOT NULL, "previous_status" character varying(20) NOT NULL, "new_status" character varying(20) NOT NULL, "reason" character varying(500) NOT NULL, "actor_user_id" uuid, "actor_name" character varying(160) NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "CHK_company_status_history_previous" CHECK ("previous_status" IN ('trial', 'active', 'past_due', 'restricted', 'suspended', 'cancelled')), CONSTRAINT "CHK_company_status_history_new" CHECK ("new_status" IN ('trial', 'active', 'suspended')), CONSTRAINT "CHK_company_status_history_changed" CHECK ("previous_status" <> "new_status"), CONSTRAINT "CHK_company_status_history_reason" CHECK (char_length(btrim("reason")) BETWEEN 5 AND 500), CONSTRAINT "PK_company_status_history" PRIMARY KEY ("company_status_history_id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_company_status_history_distributor_created" ON "company_status_history" ("distributor_id", "created_at") `,
    );
    await queryRunner.query(
      `ALTER TABLE "company_status_history" ADD CONSTRAINT "FK_company_status_history_distributor" FOREIGN KEY ("distributor_id") REFERENCES "distributor"("distributor_id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "company_status_history" ADD CONSTRAINT "FK_company_status_history_actor" FOREIGN KEY ("actor_user_id") REFERENCES "user"("user_id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );

    // Reconciliación: la suspendida por el ABM viejo queda suspendida en la
    // suscripción (el punto de verdad) y con su fila de historial.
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
      [MOTIVO_DE_LA_RECONCILIACION],
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // La suscripción reconciliada queda suspendida: es lo que ya decía
    // `distributor.status`, así que bajar la migración no lo deshace.
    await queryRunner.query(
      `ALTER TABLE "company_status_history" DROP CONSTRAINT "FK_company_status_history_actor"`,
    );
    await queryRunner.query(
      `ALTER TABLE "company_status_history" DROP CONSTRAINT "FK_company_status_history_distributor"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_company_status_history_distributor_created"`,
    );
    await queryRunner.query(`DROP TABLE "company_status_history"`);
  }
}
