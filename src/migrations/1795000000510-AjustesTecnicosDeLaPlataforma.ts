import { MigrationInterface, QueryRunner } from 'typeorm';

/** proceso, campo, valor de fábrica, mínimo, máximo y paso de cada ajuste. */
export const AJUSTES: ReadonlyArray<
  [string, string, number, number, number, number]
> = [
  ['scheduled_tasks', 'dispatchRetrySeconds', 60, 15, 300, 15],
  ['scheduled_tasks', 'reservationActivationSeconds', 600, 300, 86400, 300],
  [
    'scheduled_tasks',
    'unpaidReservationExpirySeconds',
    7200,
    3600,
    86400,
    3600,
  ],
  ['scheduled_tasks', 'unpaidMercadoPagoExpirySeconds', 900, 300, 86400, 300],
  ['route_batching', 'evaluationFrequencyMinutes', 15, 1, 1440, 1],
  ['route_planning', 'etaRecalcMinSeconds', 120, 30, 900, 1],
  ['route_planning', 'etaRecalcMinMeters', 300, 50, 5000, 1],
  ['document_reading', 'frequencyMinutes', 15, 5, 1440, 1],
  ['document_reading', 'batchSize', 20, 1, 100, 1],
  ['document_reading', 'maxAttempts', 3, 1, 10, 1],
];

export const CHECK_VALOR = `CASE "setting_key" ${AJUSTES.map(
  ([proceso, campo, , min, max, paso]) =>
    `WHEN '${proceso}.${campo}' THEN "value" IS NULL OR ("value" BETWEEN ${min} AND ${max} AND "value" % ${paso} = 0)`,
).join(' ')} ELSE false END`;

const PROCESOS = [...new Set(AJUSTES.map(([proceso]) => proceso))];
const camposDe = (proceso: string) =>
  AJUSTES.filter(([p]) => p === proceso).map(([, campo]) => `'${campo}'`);

/** Los técnicos no vuelven a la configuración de la empresa. */
export const CHECK_SIN_TECNICOS = PROCESOS.map(
  (p) =>
    `("module"::text <> '${p}' OR NOT ("params" ?| ARRAY[${camposDe(p).join(', ')}]))`,
).join(' AND ');

const TABLA = `(VALUES ${AJUSTES.map(
  ([proceso, campo, fabrica, min, max, paso]) =>
    `('${proceso}', '${campo}', ${fabrica}, ${min}, ${max}, ${paso})`,
).join(', ')}) AS a("proceso", "campo", "fabrica", "minimo", "maximo", "paso")`;

/**
 * Los ajustes técnicos de los procesos (cada cuánto corren, cuánto toman por
 * vez) pasan de la configuración de cada empresa a la plataforma. Lo que una
 * empresa tenía distinto del valor de fábrica queda como excepción suya: ningún
 * valor efectivo cambia. La vuelta atrás devuelve a cada empresa el valor que
 * le rige en ese momento.
 */
export class AjustesTecnicosDeLaPlataforma1795000000510
  implements MigrationInterface
{
  name = 'AjustesTecnicosDeLaPlataforma1795000000510';

  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `CREATE TABLE "platform_technical_setting" (
        "technical_setting_id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "setting_key" character varying(80) NOT NULL,
        "distributor_id" uuid,
        "value" integer,
        "reason" character varying(500) NOT NULL,
        "updated_by_user_id" uuid,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_platform_technical_setting" PRIMARY KEY ("technical_setting_id"),
        CONSTRAINT "CHK_platform_technical_setting_valor" CHECK (${CHECK_VALOR}),
        CONSTRAINT "CHK_platform_technical_setting_motivo" CHECK (char_length(btrim("reason")) BETWEEN 5 AND 500)
      )`,
    );
    await q.query(
      `ALTER TABLE "platform_technical_setting" ADD CONSTRAINT "FK_platform_technical_setting_empresa" FOREIGN KEY ("distributor_id") REFERENCES "distributor"("distributor_id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await q.query(
      `ALTER TABLE "platform_technical_setting" ADD CONSTRAINT "FK_platform_technical_setting_autor" FOREIGN KEY ("updated_by_user_id") REFERENCES "user"("user_id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await q.query(
      `CREATE UNIQUE INDEX "UQ_platform_technical_setting_general" ON "platform_technical_setting" ("setting_key") WHERE "distributor_id" IS NULL`,
    );
    await q.query(
      `CREATE UNIQUE INDEX "UQ_platform_technical_setting_empresa" ON "platform_technical_setting" ("distributor_id", "setting_key") WHERE "distributor_id" IS NOT NULL`,
    );

    // Un valor guardado fuera de rango no regía (se leía el de fábrica): no pasa.
    await q.query(
      `INSERT INTO "platform_technical_setting"
         ("setting_key", "distributor_id", "value", "reason", "updated_by_user_id")
       SELECT v."proceso" || '.' || v."campo", v."distributor_id", v."valor"::integer,
              'Valor que la empresa tenía configurado', v."updated_by_user_id"
         FROM (
           SELECT a.*, mc."distributor_id", mc."updated_by_user_id",
                  CASE WHEN jsonb_typeof(mc."params" -> a."campo") = 'number'
                       THEN (mc."params" ->> a."campo")::numeric END AS "valor"
             FROM "module_config" mc
             JOIN ${TABLA} ON a."proceso" = mc."module"::text
         ) v
        WHERE v."valor" = trunc(v."valor")
          AND v."valor" BETWEEN v."minimo" AND v."maximo"
          AND v."valor" % v."paso" = 0
          AND v."valor" <> v."fabrica"`,
    );
    for (const p of PROCESOS) {
      await q.query(
        `UPDATE "module_config" SET "params" = "params" - ARRAY[${camposDe(p).join(', ')}]
          WHERE "module"::text = '${p}' AND "params" ?| ARRAY[${camposDe(p).join(', ')}]`,
      );
    }
    await q.query(
      `ALTER TABLE "module_config" ADD CONSTRAINT "CHK_module_config_sin_tecnicos" CHECK (${CHECK_SIN_TECNICOS})`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "module_config" DROP CONSTRAINT "CHK_module_config_sin_tecnicos"`,
    );
    for (const p of PROCESOS) {
      await q.query(
        `INSERT INTO "module_config" ("distributor_id", "module", "params")
         SELECT d."distributor_id", '${p}',
                jsonb_object_agg(a."campo", COALESCE(e."value", g."value"))
           FROM "distributor" d
           JOIN ${TABLA} ON a."proceso" = '${p}'
           LEFT JOIN "platform_technical_setting" e
             ON e."distributor_id" = d."distributor_id" AND e."setting_key" = a."proceso" || '.' || a."campo"
           LEFT JOIN "platform_technical_setting" g
             ON g."distributor_id" IS NULL AND g."setting_key" = a."proceso" || '.' || a."campo"
          WHERE COALESCE(e."value", g."value") IS NOT NULL
          GROUP BY d."distributor_id"
         ON CONFLICT ("distributor_id", "module")
         DO UPDATE SET "params" = "module_config"."params" || EXCLUDED."params"`,
      );
    }
    await q.query(`DROP TABLE "platform_technical_setting"`);
  }
}
