import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `process_run_process_enum` suma `lead_reminder` (el aviso de los leads nuevos
 * sin tocar en 24 horas), en su propia migración: un valor nuevo de un enum no
 * se usa en la misma transacción que lo agrega.
 */
export class ProcesoDelRecordatorioDeLeads1795000000501
  implements MigrationInterface
{
  name = 'ProcesoDelRecordatorioDeLeads1795000000501';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "process_run_process_enum" ADD VALUE IF NOT EXISTS 'lead_reminder'`,
    );
  }

  /**
   * Postgres no quita valores de un enum: `lead_reminder` queda en el tipo.
   * Revertir sólo comprueba que ninguna fila lo use, para no dejar historia
   * de un proceso que el código ya no conoce.
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const tabla of [
      'process_run',
      'process_run_company',
      'process_company_state',
      'process_control',
    ]) {
      const [{ n }] = (await queryRunner.query(
        `SELECT count(*)::int AS n FROM "${tabla}" WHERE "process" = 'lead_reminder'`,
      )) as Array<{ n: number }>;
      if (n > 0) {
        throw new Error(
          `No se puede revertir: ${tabla} tiene ${n} fila(s) del proceso lead_reminder`,
        );
      }
    }
  }
}
