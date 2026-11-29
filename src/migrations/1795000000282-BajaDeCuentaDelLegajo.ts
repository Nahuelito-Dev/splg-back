import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `employee.user_removal`: lo que la baja de la cuenta de acceso dejó atrás en
 * el legajo (la cuenta que soltó y su estado previo), para que restaurar la
 * cuenta devuelva el legajo como estaba. Nulo si no hubo baja de cuenta.
 *
 * Generada con `migration:generate` y depurada a mano: el diff contra la base
 * compartida traía cambios ajenos de `insurance_installment`. El mapa de
 * auditoría va en la migración siguiente.
 */
export class BajaDeCuentaDelLegajo1795000000282 implements MigrationInterface {
  name = 'BajaDeCuentaDelLegajo1795000000282';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "employee" ADD "user_removal" jsonb`);
    await queryRunner.query(
      `CREATE INDEX "IDX_employee_user_removal" ON "employee" ((user_removal ->> 'userId')) WHERE "user_removal" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."IDX_employee_user_removal"`);
    await queryRunner.query(
      `ALTER TABLE "employee" DROP COLUMN "user_removal"`,
    );
  }
}
