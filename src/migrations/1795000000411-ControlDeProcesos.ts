import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Monitor O3 (DISENO-OBSERVABILIDAD §5.3): `process_control`, la pausa de un
 * proceso automático entero (`distributor_id` nulo) o de una empresa.
 * Reanudar es la baja lógica de la fila. El único parcial deja una sola pausa
 * vigente por proceso y empresa (o global): es sobre una expresión, así que
 * TypeORM no lo modela. La tabla es configuración y entra en la auditoría por
 * triggers (migración siguiente).
 */
export class ControlDeProcesos1795000000411 implements MigrationInterface {
  name = 'ControlDeProcesos1795000000411';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "process_control" ("control_id" uuid NOT NULL DEFAULT uuid_generate_v4(), "process" "public"."process_run_process_enum" NOT NULL, "distributor_id" uuid, "paused" boolean NOT NULL DEFAULT true, "reason" character varying(300) NOT NULL, "public_message" character varying(200), "paused_until" TIMESTAMP WITH TIME ZONE, "updated_by" uuid NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deleted_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "CHK_process_control_vencimiento" CHECK ("paused_until" IS NULL OR "paused_until" > "created_at"), CONSTRAINT "CHK_process_control_mensaje" CHECK ("public_message" IS NULL OR char_length(btrim("public_message")) BETWEEN 1 AND 200), CONSTRAINT "CHK_process_control_motivo" CHECK (char_length(btrim("reason")) BETWEEN 10 AND 300), CONSTRAINT "PK_process_control" PRIMARY KEY ("control_id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_process_control_vigente" ON "process_control" ("process", (COALESCE("distributor_id", '00000000-0000-0000-0000-000000000000'::uuid))) WHERE "deleted_at" IS NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "process_control" ADD CONSTRAINT "FK_process_control_distributor" FOREIGN KEY ("distributor_id") REFERENCES "distributor"("distributor_id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "process_control" ADD CONSTRAINT "FK_process_control_updated_by" FOREIGN KEY ("updated_by") REFERENCES "user"("user_id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "process_control" DROP CONSTRAINT "FK_process_control_updated_by"`,
    );
    await queryRunner.query(
      `ALTER TABLE "process_control" DROP CONSTRAINT "FK_process_control_distributor"`,
    );
    await queryRunner.query(`DROP INDEX "public"."UQ_process_control_vigente"`);
    await queryRunner.query(`DROP TABLE "process_control"`);
  }
}
