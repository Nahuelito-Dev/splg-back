import { MigrationInterface, QueryRunner } from 'typeorm';
import { AJUSTES } from './1795000000510-AjustesTecnicosDeLaPlataforma';

/** proceso, campo, valor de fábrica, mínimo, máximo y paso del ajuste que se suma. */
export const SONDEO: [string, string, number, number, number, number] = [
  'integration_probe',
  'frequencyMinutes',
  5,
  5,
  60,
  5,
];

/** Los ajustes que rigen después de esta migración: los de la 510 más el del sondeo. */
export const AJUSTES_VIGENTES: typeof AJUSTES = [...AJUSTES, SONDEO];

const checkCon = (ajustes: typeof AJUSTES): string =>
  `CASE "setting_key" ${ajustes
    .map(
      ([proceso, campo, , min, max, paso]) =>
        `WHEN '${proceso}.${campo}' THEN "value" IS NULL OR ("value" BETWEEN ${min} AND ${max} AND "value" % ${paso} = 0)`,
    )
    .join(' ')} ELSE false END`;

export const CHECK_VALOR_VIGENTE = checkCon(AJUSTES_VIGENTES);

/**
 * El sondeo de las integraciones se parametriza como los demás procesos: un
 * ajuste técnico general (`integration_probe.frequencyMinutes`, de 5 a 60
 * minutos en pasos de 5). La base sólo acepta las claves conocidas, así que el
 * CHECK del valor se reemplaza por uno que incluya la nueva.
 */
export class AjusteDelSondeoDeIntegraciones1795000000532
  implements MigrationInterface
{
  name = 'AjusteDelSondeoDeIntegraciones1795000000532';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "platform_technical_setting" DROP CONSTRAINT "CHK_platform_technical_setting_valor"`,
    );
    await queryRunner.query(
      `ALTER TABLE "platform_technical_setting" ADD CONSTRAINT "CHK_platform_technical_setting_valor" CHECK (${CHECK_VALOR_VIGENTE})`,
    );
  }

  /** Con una fila del ajuste no se puede revertir: el CHECK anterior no conoce esa clave. */
  public async down(queryRunner: QueryRunner): Promise<void> {
    const [{ n }] = (await queryRunner.query(
      `SELECT count(*)::int AS n FROM "platform_technical_setting" WHERE "setting_key" = 'integration_probe.frequencyMinutes'`,
    )) as Array<{ n: number }>;
    if (n > 0) {
      throw new Error(
        `No se puede revertir: hay ${n} fila(s) del ajuste integration_probe.frequencyMinutes`,
      );
    }
    await queryRunner.query(
      `ALTER TABLE "platform_technical_setting" DROP CONSTRAINT "CHK_platform_technical_setting_valor"`,
    );
    await queryRunner.query(
      `ALTER TABLE "platform_technical_setting" ADD CONSTRAINT "CHK_platform_technical_setting_valor" CHECK (${checkCon(AJUSTES)})`,
    );
  }
}
