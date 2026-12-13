import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Alta guiada de empresas y sus plantillas (diseño de la plataforma, §4.5).
 *
 *  - `platform_template`: catálogo, zonas o parámetros de procesos que el alta
 *    copia a la empresa nueva. Son de la plataforma (sin `distributor_id`).
 *    `UQ_platform_template_nombre_vigente`: el nombre no se repite por tipo
 *    entre las vigentes, sin distinguir mayúsculas (índice funcional y parcial:
 *    la entidad lo declara con `synchronize: false`).
 *  - `onboarding_run`: el registro de cada alta. `idempotency_key` única (un
 *    reintento no crea otra empresa); un alta completa tiene su empresa y una
 *    fallida su error (`CHK_onboarding_run_empresa`, `CHK_onboarding_run_error`).
 *    FK `RESTRICT`: el registro no se borra con la empresa ni con el usuario.
 *  - `distributor_subscription.trial_ends_at`: hasta cuándo dura la prueba que
 *    fija el alta. Sólo el dato; nada lo hace vencer todavía.
 *
 * Generada con `migration:generate` y revisada: se quitaron las diferencias
 * ajenas que el generador encontró en la base (seguros, zonas, choferes). El
 * mapa de auditoría va en la 421.
 */
export class AltaGuiadaYPlantillas1795000000420 implements MigrationInterface {
  name = 'AltaGuiadaYPlantillas1795000000420';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "platform_template" ("template_id" uuid NOT NULL DEFAULT uuid_generate_v4(), "kind" character varying(20) NOT NULL, "name" character varying(80) NOT NULL, "region" character varying(80), "version" integer NOT NULL DEFAULT '1', "payload" jsonb NOT NULL, "is_active" boolean NOT NULL DEFAULT true, "created_by" uuid, "updated_by" uuid, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deleted_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "CHK_platform_template_contenido" CHECK (COALESCE(jsonb_typeof("payload") = 'object', false)), CONSTRAINT "CHK_platform_template_version" CHECK ("version" >= 1), CONSTRAINT "CHK_platform_template_region" CHECK ("region" IS NULL OR char_length(btrim("region")) BETWEEN 2 AND 80), CONSTRAINT "CHK_platform_template_nombre" CHECK (char_length(btrim("name")) BETWEEN 2 AND 80), CONSTRAINT "CHK_platform_template_tipo" CHECK ("kind" IN ('catalog', 'coverage_zones', 'process_params')), CONSTRAINT "PK_platform_template" PRIMARY KEY ("template_id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_platform_template_nombre_vigente" ON "platform_template" ("kind", lower(btrim("name"))) WHERE "deleted_at" IS NULL`,
    );
    await queryRunner.query(
      `CREATE TABLE "onboarding_run" ("onboarding_id" uuid NOT NULL DEFAULT uuid_generate_v4(), "distributor_id" uuid, "idempotency_key" uuid NOT NULL, "request_hash" character(64) NOT NULL, "status" character varying(12) NOT NULL, "request" jsonb NOT NULL, "templates_applied" jsonb NOT NULL DEFAULT '[]', "admin_user_id" uuid, "created_by" uuid NOT NULL, "error" character varying(300), "orphan_firebase_uid" character varying(128), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "CHK_onboarding_run_huella" CHECK ("request_hash" ~ '^[0-9a-f]{64}$'), CONSTRAINT "CHK_onboarding_run_plantillas" CHECK (COALESCE(jsonb_typeof("templates_applied") = 'array', false)), CONSTRAINT "CHK_onboarding_run_pedido" CHECK (COALESCE(jsonb_typeof("request") = 'object', false)), CONSTRAINT "CHK_onboarding_run_error" CHECK (("status" = 'failed') = ("error" IS NOT NULL)), CONSTRAINT "CHK_onboarding_run_empresa" CHECK (("status" = 'completed') = ("distributor_id" IS NOT NULL)), CONSTRAINT "CHK_onboarding_run_estado" CHECK ("status" IN ('completed', 'failed')), CONSTRAINT "PK_onboarding_run" PRIMARY KEY ("onboarding_id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_onboarding_run_idempotency_key" ON "onboarding_run" ("idempotency_key") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_onboarding_run_created" ON "onboarding_run" ("created_at") `,
    );
    await queryRunner.query(
      `ALTER TABLE "distributor_subscription" ADD "trial_ends_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "platform_template" ADD CONSTRAINT "FK_platform_template_created_by" FOREIGN KEY ("created_by") REFERENCES "user"("user_id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "platform_template" ADD CONSTRAINT "FK_platform_template_updated_by" FOREIGN KEY ("updated_by") REFERENCES "user"("user_id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "onboarding_run" ADD CONSTRAINT "FK_onboarding_run_distributor" FOREIGN KEY ("distributor_id") REFERENCES "distributor"("distributor_id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "onboarding_run" ADD CONSTRAINT "FK_onboarding_run_admin_user" FOREIGN KEY ("admin_user_id") REFERENCES "user"("user_id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "onboarding_run" ADD CONSTRAINT "FK_onboarding_run_created_by" FOREIGN KEY ("created_by") REFERENCES "user"("user_id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "onboarding_run" DROP CONSTRAINT "FK_onboarding_run_created_by"`,
    );
    await queryRunner.query(
      `ALTER TABLE "onboarding_run" DROP CONSTRAINT "FK_onboarding_run_admin_user"`,
    );
    await queryRunner.query(
      `ALTER TABLE "onboarding_run" DROP CONSTRAINT "FK_onboarding_run_distributor"`,
    );
    await queryRunner.query(
      `ALTER TABLE "platform_template" DROP CONSTRAINT "FK_platform_template_updated_by"`,
    );
    await queryRunner.query(
      `ALTER TABLE "platform_template" DROP CONSTRAINT "FK_platform_template_created_by"`,
    );
    await queryRunner.query(
      `ALTER TABLE "distributor_subscription" DROP COLUMN "trial_ends_at"`,
    );
    await queryRunner.query(`DROP INDEX "public"."IDX_onboarding_run_created"`);
    await queryRunner.query(
      `DROP INDEX "public"."UQ_onboarding_run_idempotency_key"`,
    );
    await queryRunner.query(`DROP TABLE "onboarding_run"`);
    await queryRunner.query(
      `DROP INDEX "public"."UQ_platform_template_nombre_vigente"`,
    );
    await queryRunner.query(`DROP TABLE "platform_template"`);
  }
}
