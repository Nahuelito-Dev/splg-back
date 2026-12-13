import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * El registro de avisos enlaza cada resultado final con su correo de la cola
 * (`email_outbox_id`) y suma el estado `discarded` (vencido o descartado a mano).
 */
export class RegistroDeAvisosConLaCola1795000000361
  implements MigrationInterface
{
  name = 'RegistroDeAvisosConLaCola1795000000361';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "notification_log" ADD "email_outbox_id" uuid`);
    await q.query(
      `ALTER TABLE "notification_log" ADD CONSTRAINT "FK_notification_log_correo" FOREIGN KEY ("email_outbox_id") REFERENCES "email_outbox"("email_outbox_id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await q.query(
      `CREATE INDEX "IDX_notification_log_correo" ON "notification_log" ("email_outbox_id")`,
    );
    await q.query(
      `ALTER TABLE "notification_log" DROP CONSTRAINT "CHK_notification_log_estado"`,
    );
    await q.query(
      `ALTER TABLE "notification_log" ADD CONSTRAINT "CHK_notification_log_estado" CHECK ("status" IN ('sent', 'failed', 'skipped', 'discarded'))`,
    );
  }

  /**
   * Un aviso `discarded` no cabe en el CHECK anterior: se pasa a `skipped` (no
   * salió, con su motivo en `error`) antes de recrearlo, para que la reversión
   * no falle con datos reales.
   */
  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `UPDATE "notification_log" SET "status" = 'skipped' WHERE "status" = 'discarded'`,
    );
    await q.query(
      `ALTER TABLE "notification_log" DROP CONSTRAINT "CHK_notification_log_estado"`,
    );
    await q.query(
      `ALTER TABLE "notification_log" ADD CONSTRAINT "CHK_notification_log_estado" CHECK ("status" IN ('sent', 'failed', 'skipped'))`,
    );
    await q.query(`DROP INDEX "IDX_notification_log_correo"`);
    await q.query(
      `ALTER TABLE "notification_log" DROP CONSTRAINT "FK_notification_log_correo"`,
    );
    await q.query(
      `ALTER TABLE "notification_log" DROP COLUMN "email_outbox_id"`,
    );
  }
}
