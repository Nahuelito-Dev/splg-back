import { MigrationInterface, QueryRunner } from 'typeorm';

const PROCESOS = ['integration_probe', 'integration_purge'];
const TABLAS = [
  'process_run',
  'process_run_company',
  'process_company_state',
  'process_control',
];

/**
 * `process_run_process_enum` suma `integration_probe` (el sondeo de los
 * servicios externos) e `integration_purge` (la purga de su telemetría), en su
 * propia migración: un valor nuevo de un enum no se usa en la misma
 * transacción que lo agrega.
 */
export class ProcesosDeLasIntegraciones1795000000531
  implements MigrationInterface
{
  name = 'ProcesosDeLasIntegraciones1795000000531';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const proceso of PROCESOS) {
      await queryRunner.query(
        `ALTER TYPE "process_run_process_enum" ADD VALUE IF NOT EXISTS '${proceso}'`,
      );
    }
  }

  /**
   * Postgres no quita valores de un enum: quedan en el tipo. Revertir sólo
   * comprueba que ninguna fila los use, para no dejar historia de procesos que
   * el código ya no conoce.
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const tabla of TABLAS) {
      for (const proceso of PROCESOS) {
        const [{ n }] = (await queryRunner.query(
          `SELECT count(*)::int AS n FROM "${tabla}" WHERE "process" = '${proceso}'`,
        )) as Array<{ n: number }>;
        if (n > 0) {
          throw new Error(
            `No se puede revertir: ${tabla} tiene ${n} fila(s) del proceso ${proceso}`,
          );
        }
      }
    }
  }
}
