import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Monitor O2 (DISENO-OBSERVABILIDAD §5.2): lo que pasó con cada empresa en
 * cada corrida y el estado vigente de cada proceso en cada empresa.
 *
 *  - `process_run_company`: una fila por empresa y corrida (nunca las
 *    salteadas por módulo o estado). Se borra con su corrida.
 *  - `process_company_state`: una fila por proceso y empresa, con las fallas
 *    seguidas, el espejo del cortacircuito y la última vez que el proceso hizo
 *    trabajo para la empresa.
 *
 * Las dos son telemetría: quedan fuera de la auditoría por triggers, como
 * `process_run`. Los índices con orden descendente no los modela TypeORM.
 */
export class EstadoPorEmpresaDeLosProcesos1795000000410
  implements MigrationInterface
{
  name = 'EstadoPorEmpresaDeLosProcesos1795000000410';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."process_company_status" AS ENUM('ok', 'partial', 'failed', 'timeout', 'locked', 'circuit_open', 'paused')`,
    );
    await queryRunner.query(
      `CREATE TABLE "process_run_company" ("run_id" uuid NOT NULL, "distributor_id" uuid NOT NULL, "process" "public"."process_run_process_enum" NOT NULL, "started_at" TIMESTAMP WITH TIME ZONE NOT NULL, "duration_ms" integer, "status" "public"."process_company_status" NOT NULL, "counters" jsonb NOT NULL DEFAULT '{}', "error" text, "error_fingerprint" character(16), CONSTRAINT "CHK_process_run_company_huella" CHECK ("error_fingerprint" IS NULL OR "error_fingerprint" ~ '^[0-9a-f]{16}$'), CONSTRAINT "CHK_process_run_company_error" CHECK ("error" IS NULL OR char_length("error") <= 300), CONSTRAINT "CHK_process_run_company_contadores" CHECK (jsonb_typeof("counters") = 'object'), CONSTRAINT "CHK_process_run_company_duracion" CHECK ("duration_ms" IS NULL OR "duration_ms" >= 0), CONSTRAINT "PK_process_run_company" PRIMARY KEY ("run_id", "distributor_id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_process_run_company_empresa" ON "process_run_company" ("distributor_id", "process", "started_at" DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_process_run_company_estado" ON "process_run_company" ("process", "status", "started_at" DESC)`,
    );
    await queryRunner.query(
      `CREATE TABLE "process_company_state" ("process" "public"."process_run_process_enum" NOT NULL, "distributor_id" uuid NOT NULL, "last_status" "public"."process_company_status" NOT NULL, "last_run_at" TIMESTAMP WITH TIME ZONE NOT NULL, "last_ok_at" TIMESTAMP WITH TIME ZONE, "last_failure_at" TIMESTAMP WITH TIME ZONE, "last_error" text, "consecutive_failures" integer NOT NULL DEFAULT '0', "circuit_open_until" TIMESTAMP WITH TIME ZONE, "last_activity_at" TIMESTAMP WITH TIME ZONE, "last_activity_counters" jsonb, "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "CHK_process_company_state_actividad" CHECK ("last_activity_counters" IS NULL OR jsonb_typeof("last_activity_counters") = 'object'), CONSTRAINT "CHK_process_company_state_error" CHECK ("last_error" IS NULL OR char_length("last_error") <= 300), CONSTRAINT "CHK_process_company_state_fallas" CHECK ("consecutive_failures" >= 0), CONSTRAINT "PK_process_company_state" PRIMARY KEY ("process", "distributor_id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_process_company_state_empresa" ON "process_company_state" ("distributor_id") `,
    );
    await queryRunner.query(
      `ALTER TABLE "process_run_company" ADD CONSTRAINT "FK_process_run_company_run" FOREIGN KEY ("run_id") REFERENCES "process_run"("run_id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "process_run_company" ADD CONSTRAINT "FK_process_run_company_distributor" FOREIGN KEY ("distributor_id") REFERENCES "distributor"("distributor_id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "process_company_state" ADD CONSTRAINT "FK_process_company_state_distributor" FOREIGN KEY ("distributor_id") REFERENCES "distributor"("distributor_id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "process_company_state" DROP CONSTRAINT "FK_process_company_state_distributor"`,
    );
    await queryRunner.query(
      `ALTER TABLE "process_run_company" DROP CONSTRAINT "FK_process_run_company_distributor"`,
    );
    await queryRunner.query(
      `ALTER TABLE "process_run_company" DROP CONSTRAINT "FK_process_run_company_run"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_process_company_state_empresa"`,
    );
    await queryRunner.query(`DROP TABLE "process_company_state"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_process_run_company_estado"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_process_run_company_empresa"`,
    );
    await queryRunner.query(`DROP TABLE "process_run_company"`);
    await queryRunner.query(`DROP TYPE "public"."process_company_status"`);
  }
}
