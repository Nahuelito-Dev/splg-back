import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `process_run_process_enum` suma `email_outbox_process` (el trabajador de la
 * cola de correos), en su propia migración: un valor nuevo de un enum no se usa en la misma transacción que
 * lo agrega.
 */
export class ProcesosDeLaColaDeCorreos1795000000362
  implements MigrationInterface
{
  name = 'ProcesosDeLaColaDeCorreos1795000000362';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "process_run_process_enum" ADD VALUE IF NOT EXISTS 'email_outbox_process'`,
    );
  }

  /** Los valores quedan: Postgres no quita valores de un enum y sus corridas son historia. */
  public async down(): Promise<void> {}
}
