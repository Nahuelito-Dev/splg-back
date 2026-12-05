import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Alta guiada, compensación durable de la cuenta de Firebase:
 *
 *  - `onboarding_run.status` admite `pending`: el intento se registra antes de
 *    crear la cuenta y guarda su uid apenas Firebase lo devuelve.
 *    `CHK_onboarding_run_empresa` y `CHK_onboarding_run_error` ya admiten
 *    `pending` tal como están (no tiene empresa ni error): no cambian.
 *  - `CHK_onboarding_run_admin`: un alta completa tiene su primer
 *    administrador, y sólo ella. Si hay filas que no lo cumplen, la migración
 *    falla con la cantidad: no las arregla en silencio.
 *  - `process_run_process_enum` suma `onboarding_cleanup` (la limpieza
 *    programada de las cuentas huérfanas). El valor no se usa en esta misma
 *    transacción.
 */
export class AltaGuiadaIntentoPendienteYAdmin1795000000451
  implements MigrationInterface
{
  name = 'AltaGuiadaIntentoPendienteYAdmin1795000000451';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DO $$
       DECLARE n integer;
       BEGIN
         SELECT count(*) INTO n FROM "onboarding_run"
          WHERE ("status" = 'completed') <> ("admin_user_id" IS NOT NULL);
         IF n > 0 THEN
           RAISE EXCEPTION 'onboarding_run: % alta(s) no cumplen CHK_onboarding_run_admin (completed si y sólo si admin_user_id no es NULL). Revisalas a mano antes de migrar', n;
         END IF;
       END $$`,
    );
    await queryRunner.query(
      `ALTER TABLE "onboarding_run" DROP CONSTRAINT "CHK_onboarding_run_estado"`,
    );
    await queryRunner.query(
      `ALTER TABLE "onboarding_run" ADD CONSTRAINT "CHK_onboarding_run_estado" CHECK ("status" IN ('pending', 'completed', 'failed'))`,
    );
    await queryRunner.query(
      `ALTER TABLE "onboarding_run" ADD CONSTRAINT "CHK_onboarding_run_admin" CHECK (("status" = 'completed') = ("admin_user_id" IS NOT NULL))`,
    );
    await queryRunner.query(
      `ALTER TYPE "process_run_process_enum" ADD VALUE IF NOT EXISTS 'onboarding_cleanup'`,
    );
  }

  /**
   * Vuelve a los dos estados. Si hay intentos `pending`, falla con la cantidad:
   * son altas sin cerrar que hay que resolver antes. El valor del enum queda
   * (Postgres no quita valores y sus corridas son historia).
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DO $$
       DECLARE n integer;
       BEGIN
         SELECT count(*) INTO n FROM "onboarding_run" WHERE "status" = 'pending';
         IF n > 0 THEN
           RAISE EXCEPTION 'onboarding_run: % alta(s) en curso (pending). Resolvelas antes de deshacer la migración', n;
         END IF;
       END $$`,
    );
    await queryRunner.query(
      `ALTER TABLE "onboarding_run" DROP CONSTRAINT "CHK_onboarding_run_admin"`,
    );
    await queryRunner.query(
      `ALTER TABLE "onboarding_run" DROP CONSTRAINT "CHK_onboarding_run_estado"`,
    );
    await queryRunner.query(
      `ALTER TABLE "onboarding_run" ADD CONSTRAINT "CHK_onboarding_run_estado" CHECK ("status" IN ('completed', 'failed'))`,
    );
  }
}
