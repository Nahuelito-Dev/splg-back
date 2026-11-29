import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Veto de un cliente por una distribuidora (`customer_veto`): una fila por
 * veto, con quién lo puso, cuándo y por qué; levantarlo marca `lifted_at` y
 * `lifted_by_user_id` (borrado lógico, la historia queda).
 *
 *  - `UQ_customer_veto_vigente`: un solo veto vigente (sin levantar) por
 *    cliente y empresa.
 *  - `CHK_customer_veto_motivo`: el motivo no puede estar vacío.
 *  - `CHK_customer_veto_levantado`: quién lo levantó sólo con la fecha.
 *  - FK al usuario `RESTRICT` (el veto no se borra con la cuenta); a la
 *    empresa `CASCADE`, como `customer_distributor`; a quien lo puso o lo
 *    levantó `SET NULL`.
 *
 * Generada con `migration:generate` y depurada a mano: el diff contra la base
 * compartida traía cambios ajenos de `insurance_installment` que no son de esta
 * tanda. El mapa de auditoría va en la migración siguiente.
 */
export class VetoDeClientes1795000000280 implements MigrationInterface {
  name = 'VetoDeClientes1795000000280';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "customer_veto" ("veto_id" uuid NOT NULL DEFAULT uuid_generate_v4(), "user_id" uuid NOT NULL, "distributor_id" uuid NOT NULL, "reason" character varying(500) NOT NULL, "vetoed_by_user_id" uuid, "vetoed_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "lifted_at" TIMESTAMP WITH TIME ZONE, "lifted_by_user_id" uuid, CONSTRAINT "CHK_customer_veto_levantado" CHECK ("lifted_by_user_id" IS NULL OR "lifted_at" IS NOT NULL), CONSTRAINT "CHK_customer_veto_motivo" CHECK (btrim("reason") <> ''), CONSTRAINT "PK_customer_veto" PRIMARY KEY ("veto_id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_customer_veto_distributor" ON "customer_veto" ("distributor_id") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_customer_veto_vigente" ON "customer_veto" ("user_id", "distributor_id") WHERE "lifted_at" IS NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "customer_veto" ADD CONSTRAINT "FK_customer_veto_user" FOREIGN KEY ("user_id") REFERENCES "user"("user_id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "customer_veto" ADD CONSTRAINT "FK_customer_veto_distributor" FOREIGN KEY ("distributor_id") REFERENCES "distributor"("distributor_id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "customer_veto" ADD CONSTRAINT "FK_customer_veto_vetoed_by" FOREIGN KEY ("vetoed_by_user_id") REFERENCES "user"("user_id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "customer_veto" ADD CONSTRAINT "FK_customer_veto_lifted_by" FOREIGN KEY ("lifted_by_user_id") REFERENCES "user"("user_id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "customer_veto" DROP CONSTRAINT "FK_customer_veto_lifted_by"`,
    );
    await queryRunner.query(
      `ALTER TABLE "customer_veto" DROP CONSTRAINT "FK_customer_veto_vetoed_by"`,
    );
    await queryRunner.query(
      `ALTER TABLE "customer_veto" DROP CONSTRAINT "FK_customer_veto_distributor"`,
    );
    await queryRunner.query(
      `ALTER TABLE "customer_veto" DROP CONSTRAINT "FK_customer_veto_user"`,
    );
    await queryRunner.query(`DROP INDEX "public"."UQ_customer_veto_vigente"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_customer_veto_distributor"`,
    );
    await queryRunner.query(`DROP TABLE "customer_veto"`);
  }
}
