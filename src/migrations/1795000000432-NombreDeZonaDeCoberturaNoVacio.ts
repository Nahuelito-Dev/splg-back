import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * El nombre de una zona de cobertura no puede quedar vacío ni en blanco
 * (`CHK_coverage_zone_nombre`; las zonas dadas de baja no cuentan). Una zona vigente que hoy no la cumple
 * pasa a llamarse «Zona sin nombre (<id>)» para que el despliegue no se frene; el cambio queda en la
 * auditoría de la base como cualquier otro UPDATE. "En blanco" es sin ningún carácter visible: espacios,
 * tabulaciones y saltos de línea cuentan como blanco, igual que en el DTO.
 */
export class NombreDeZonaDeCoberturaNoVacio1795000000432
  implements MigrationInterface
{
  name = 'NombreDeZonaDeCoberturaNoVacio1795000000432';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE coverage_zone
          SET name = 'Zona sin nombre (' || coverage_zone_id::text || ')'
        WHERE name !~ '\\S' AND "deletedAt" IS NULL`,
    );
    // Las zonas ya dadas de baja quedan como historia: la restricción no las
    // mira, así que no hace falta tocar ninguna fila.
    await queryRunner.query(
      `ALTER TABLE "coverage_zone" ADD CONSTRAINT "CHK_coverage_zone_nombre" CHECK ("name" ~ '\\S' OR "deletedAt" IS NOT NULL)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "coverage_zone" DROP CONSTRAINT "CHK_coverage_zone_nombre"`,
    );
  }
}
