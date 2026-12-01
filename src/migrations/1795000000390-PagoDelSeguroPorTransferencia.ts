import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * F14: el pago de una cuota del seguro puede ser por transferencia. La aseguradora
 * guarda su alias, su CBU y el titular (junto al enlace de pago que ya tenía): «Pagar»
 * abre el enlace o, si no hay, muestra el alias/CBU. Sólo agrega columnas nulas:
 * las aseguradoras que ya existen quedan como estaban.
 */
/**
 * CBU válido según el BCRA: 22 dígitos y los dos verificadores (bloque del banco,
 * pesos 7-1-3-9-7-1-3, y bloque de la cuenta, pesos 3-9-7-1-3-9-7-1-3-9-7-1-3).
 */
export const FUNCION_CBU = `CREATE OR REPLACE FUNCTION es_cbu_valido(cbu text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT cbu ~ '^[0-9]{22}$'
    AND (10 - (
      substr(cbu, 1, 1)::int * 7 + substr(cbu, 2, 1)::int * 1 + substr(cbu, 3, 1)::int * 3 +
      substr(cbu, 4, 1)::int * 9 + substr(cbu, 5, 1)::int * 7 + substr(cbu, 6, 1)::int * 1 +
      substr(cbu, 7, 1)::int * 3) % 10) % 10 = substr(cbu, 8, 1)::int
    AND (10 - (
      substr(cbu, 9, 1)::int * 3 + substr(cbu, 10, 1)::int * 9 + substr(cbu, 11, 1)::int * 7 +
      substr(cbu, 12, 1)::int * 1 + substr(cbu, 13, 1)::int * 3 + substr(cbu, 14, 1)::int * 9 +
      substr(cbu, 15, 1)::int * 7 + substr(cbu, 16, 1)::int * 1 + substr(cbu, 17, 1)::int * 3 +
      substr(cbu, 18, 1)::int * 9 + substr(cbu, 19, 1)::int * 7 + substr(cbu, 20, 1)::int * 1 +
      substr(cbu, 21, 1)::int * 3) % 10) % 10 = substr(cbu, 22, 1)::int
$$`;

/** Alias y CBU con forma válida, y con alguno de los dos el titular es obligatorio y no puede estar en blanco. */
export const CHK_TRANSFERENCIA = `("payment_alias" IS NULL OR "payment_alias" ~ '^[A-Za-z0-9.-]{6,20}$') AND ("payment_cbu" IS NULL OR es_cbu_valido("payment_cbu")) AND (("payment_alias" IS NULL AND "payment_cbu" IS NULL) = ("payment_holder" IS NULL)) AND ("payment_holder" IS NULL OR char_length(btrim("payment_holder")) >= 2)`;

export class PagoDelSeguroPorTransferencia1795000000390
  implements MigrationInterface
{
  name = 'PagoDelSeguroPorTransferencia1795000000390';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "insurer" ADD "payment_alias" character varying(20)`,
    );
    await queryRunner.query(
      `ALTER TABLE "insurer" ADD "payment_cbu" character varying(22)`,
    );
    await queryRunner.query(
      `ALTER TABLE "insurer" ADD "payment_holder" character varying(120)`,
    );
    await queryRunner.query(FUNCION_CBU);
    await queryRunner.query(
      `ALTER TABLE "insurer" ADD CONSTRAINT "CHK_insurer_transferencia" CHECK (${CHK_TRANSFERENCIA})`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "insurer" DROP CONSTRAINT "CHK_insurer_transferencia"`,
    );
    await queryRunner.query(`DROP FUNCTION IF EXISTS es_cbu_valido(text)`);
    await queryRunner.query(
      `ALTER TABLE "insurer" DROP COLUMN "payment_holder"`,
    );
    await queryRunner.query(`ALTER TABLE "insurer" DROP COLUMN "payment_cbu"`);
    await queryRunner.query(
      `ALTER TABLE "insurer" DROP COLUMN "payment_alias"`,
    );
  }
}
