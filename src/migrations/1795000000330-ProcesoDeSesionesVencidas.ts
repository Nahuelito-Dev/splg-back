import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `process_run_process_enum` suma `user_session_expiry` (el barrido que cierra
 * con `expired` las sesiones de usuario vencidas), en su propia migración: un
 * valor nuevo de un enum no se usa en la misma transacción que lo agrega.
 */
export class ProcesoDeSesionesVencidas1795000000330
  implements MigrationInterface
{
  name = 'ProcesoDeSesionesVencidas1795000000330';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "process_run_process_enum" ADD VALUE IF NOT EXISTS 'user_session_expiry'`,
    );
  }

  /** El valor queda: Postgres no quita valores de un enum y sus corridas son historia. */
  public async down(): Promise<void> {}
}
