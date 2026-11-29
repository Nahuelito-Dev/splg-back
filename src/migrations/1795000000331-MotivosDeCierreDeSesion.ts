import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `user_session`: bloquear, dar de baja o cambiar la clave de una cuenta cierra
 * sus sesiones abiertas con un motivo propio (`blocked`, `removed`,
 * `password_changed`, `company_removed`), así que el CHECK del motivo los admite. Suma además el
 * índice parcial por vencimiento de las sesiones abiertas, que recorre el
 * barrido de vencidas sin leer la tabla entera.
 *
 * Las filas que ya existen siguen cumpliendo el CHECK nuevo: sólo se amplía.
 */
export class MotivosDeCierreDeSesion1795000000331
  implements MigrationInterface
{
  name = 'MotivosDeCierreDeSesion1795000000331';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "user_session" DROP CONSTRAINT "CHK_user_session_motivo"`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_session" ADD CONSTRAINT "CHK_user_session_motivo" CHECK ("close_reason" IS NULL OR "close_reason" IN ('logout', 'logout_all', 'expired', 'blocked', 'removed', 'password_changed', 'company_removed'))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_user_session_vencimiento" ON "user_session" ("expires_at") WHERE "closed_at" IS NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."IDX_user_session_vencimiento"`,
    );
    // Las filas cerradas con un motivo nuevo pasan a `logout_all`, el más cercano,
    // para que el CHECK anterior se pueda volver a poner.
    await queryRunner.query(
      `UPDATE "user_session" SET "close_reason" = 'logout_all' WHERE "close_reason" IN ('blocked', 'removed', 'password_changed', 'company_removed')`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_session" DROP CONSTRAINT "CHK_user_session_motivo"`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_session" ADD CONSTRAINT "CHK_user_session_motivo" CHECK ("close_reason" IS NULL OR "close_reason" IN ('logout', 'logout_all', 'expired'))`,
    );
  }
}
