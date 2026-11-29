import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Sesión única por usuario: un ingreso nuevo cierra las otras sesiones abiertas
 * de la cuenta con `close_reason = 'replaced'`, así que el CHECK del motivo lo
 * admite. Sólo se amplía: las filas que ya existen siguen cumpliéndolo.
 */
export class SesionReemplazada1795000000350 implements MigrationInterface {
  name = 'SesionReemplazada1795000000350';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "user_session" DROP CONSTRAINT "CHK_user_session_motivo"`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_session" ADD CONSTRAINT "CHK_user_session_motivo" CHECK ("close_reason" IS NULL OR "close_reason" IN ('logout', 'logout_all', 'expired', 'blocked', 'removed', 'password_changed', 'company_removed', 'replaced'))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Las reemplazadas pasan a `logout`, el más cercano (la sesión de ese
    // dispositivo terminó), para que el CHECK anterior se pueda volver a poner.
    await queryRunner.query(
      `UPDATE "user_session" SET "close_reason" = 'logout' WHERE "close_reason" = 'replaced'`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_session" DROP CONSTRAINT "CHK_user_session_motivo"`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_session" ADD CONSTRAINT "CHK_user_session_motivo" CHECK ("close_reason" IS NULL OR "close_reason" IN ('logout', 'logout_all', 'expired', 'blocked', 'removed', 'password_changed', 'company_removed'))`,
    );
  }
}
