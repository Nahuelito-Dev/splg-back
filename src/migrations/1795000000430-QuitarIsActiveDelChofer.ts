import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Saca `delivery.isActive`: la habilitación vive en `isEnabled` y la presencia
 * en `isAvailable`, y nada del sistema (API, panel ni apps) lee esta columna.
 * Es baja de un dato en desuso, no de filas.
 */
export class QuitarIsActiveDelChofer1795000000430
  implements MigrationInterface
{
  name = 'QuitarIsActiveDelChofer1795000000430';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "delivery" DROP COLUMN "isActive"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "delivery" ADD COLUMN "isActive" boolean NOT NULL DEFAULT true`,
    );
    await queryRunner.query(`UPDATE "delivery" SET "isActive" = "isEnabled"`);
  }
}
