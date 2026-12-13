import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `process_run_process_enum` suma `company_trial_watch` (la vigilancia diaria
 * de las pruebas que vencen y de las empresas sin administrador), en su propia
 * migración: un valor nuevo de un enum no se usa en la misma transacción que
 * lo agrega.
 */
export class ProcesoDeLaVigilanciaDeEmpresas1795000000520
  implements MigrationInterface
{
  name = 'ProcesoDeLaVigilanciaDeEmpresas1795000000520';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "process_run_process_enum" ADD VALUE IF NOT EXISTS 'company_trial_watch'`,
    );
  }

  /**
   * Postgres no quita valores de un enum: `company_trial_watch` queda en el
   * tipo. Revertir sólo comprueba que ninguna fila lo use, para no dejar
   * historia de un proceso que el código ya no conoce.
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const tabla of [
      'process_run',
      'process_run_company',
      'process_company_state',
      'process_control',
    ]) {
      const [{ n }] = (await queryRunner.query(
        `SELECT count(*)::int AS n FROM "${tabla}" WHERE "process" = 'company_trial_watch'`,
      )) as Array<{ n: number }>;
      if (n > 0) {
        throw new Error(
          `No se puede revertir: ${tabla} tiene ${n} fila(s) del proceso company_trial_watch`,
        );
      }
    }
  }
}
