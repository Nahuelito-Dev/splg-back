import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Saldo de una reserva por Mercado Pago (C3): la reserva con la seña paga puede pagar el
 * resto al entregar con un checkout propio (además del efectivo al chofer).
 *  - `payment.is_balance`: el intento de cobro es el del saldo (nunca seña y saldo a la vez).
 *  - `order.balance_gateway_payment_id`: el pago de la pasarela que cobró el saldo, único,
 *    para distinguir un reintento del aviso de un segundo cobro.
 * Sólo agrega: las filas que ya existen quedan con `false` y `NULL`.
 */
export class CobroDelSaldoDeLaReserva1795000000380
  implements MigrationInterface
{
  name = 'CobroDelSaldoDeLaReserva1795000000380';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "payment" ADD "is_balance" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "payment" ADD CONSTRAINT "CHK_payment_sena_o_saldo" CHECK (NOT ("is_deposit" AND "is_balance"))`,
    );
    await queryRunner.query(
      `ALTER TABLE "order" ADD "balance_gateway_payment_id" character varying(100)`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_88d815e7e5ed8d8f2b0d80caca" ON "order" ("balance_gateway_payment_id") WHERE "balance_gateway_payment_id" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."IDX_88d815e7e5ed8d8f2b0d80caca"`,
    );
    await queryRunner.query(
      `ALTER TABLE "order" DROP COLUMN "balance_gateway_payment_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payment" DROP CONSTRAINT "CHK_payment_sena_o_saldo"`,
    );
    await queryRunner.query(`ALTER TABLE "payment" DROP COLUMN "is_balance"`);
  }
}
