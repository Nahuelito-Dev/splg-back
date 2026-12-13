import { MigrationInterface, QueryRunner } from 'typeorm';

const INTEGRACIONES = `'mercadopago', 'firebase_auth', 'fcm', 's3', 'osrm', 'resend', 'document_reader', 'redis', 'postgres'`;
const OPERACIONES = `'payment_get', 'payment_search', 'preference_create', 'preference_update', 'refund_create', 'chargeback_get', 'report_request', 'report_list', 'report_download', 'webhook_in', 'verify_token', 'user_create', 'user_get', 'user_update', 'user_delete', 'revoke_tokens', 'link_generate', 'send', 'put', 'get', 'delete', 'sign', 'probe', 'table', 'route', 'read', 'assistant_query'`;
const TIPOS = `'webhook_received', 'call_failed', 'fallback', 'credential_rejected', 'probe_failed', 'probe_recovered', 'reprocessed'`;
const RESULTADOS = `'ok', 'invalid_signature', 'duplicate', 'ignored', 'error', 'timeout'`;

/**
 * Integraciones observadas (DISENO-OBSERVABILIDAD §5.4, etapa O5):
 *
 *  - `integration_call_minute`: llamadas por integración, operación, empresa y
 *    minuto, con el histograma de demora. Cada instancia vuelca sus baldes
 *    sumando en la misma fila (`ON CONFLICT DO UPDATE`).
 *  - `integration_event`: lo notable, una fila por evento (fallas, credenciales
 *    rechazadas, fallbacks, sondeos y bitácora de webhooks).
 *
 * Las dos son telemetría: quedan fuera de la auditoría por triggers, como
 * `process_run`, y sin FK a la empresa para que nunca impidan operar. El
 * vocabulario de los CHECK está escrito acá y no importado del código: si el
 * vocabulario crece, otra migración reemplaza los CHECK. Los índices con orden
 * descendente no los modela TypeORM.
 */
export class IntegracionesObservadas1795000000530
  implements MigrationInterface
{
  name = 'IntegracionesObservadas1795000000530';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "integration_call_minute" ("integration" character varying(30) NOT NULL, "operation" character varying(40) NOT NULL, "distributor_key" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000', "bucket" TIMESTAMP WITH TIME ZONE NOT NULL, "calls" integer NOT NULL DEFAULT '0', "errors" integer NOT NULL DEFAULT '0', "timeouts" integer NOT NULL DEFAULT '0', "fallbacks" integer NOT NULL DEFAULT '0', "rejected" integer NOT NULL DEFAULT '0', "sum_ms" bigint NOT NULL DEFAULT '0', "max_ms" integer NOT NULL DEFAULT '0', "lat_le_100" integer NOT NULL DEFAULT '0', "lat_le_300" integer NOT NULL DEFAULT '0', "lat_le_1000" integer NOT NULL DEFAULT '0', "lat_le_3000" integer NOT NULL DEFAULT '0', "lat_gt_3000" integer NOT NULL DEFAULT '0', CONSTRAINT "CHK_integration_call_minute_contadores" CHECK ("calls" >= 0 AND "errors" >= 0 AND "timeouts" >= 0 AND "fallbacks" >= 0 AND "rejected" >= 0 AND "sum_ms" >= 0 AND "max_ms" >= 0), CONSTRAINT "CHK_integration_call_minute_operacion" CHECK ("operation" IN (${OPERACIONES})), CONSTRAINT "CHK_integration_call_minute_integracion" CHECK ("integration" IN (${INTEGRACIONES})), CONSTRAINT "PK_integration_call_minute" PRIMARY KEY ("integration", "operation", "distributor_key", "bucket"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_integration_call_minute_bucket" ON "integration_call_minute" ("bucket")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_integration_call_minute_empresa" ON "integration_call_minute" ("distributor_key", "integration", "bucket" DESC)`,
    );
    await queryRunner.query(
      `CREATE TABLE "integration_event" ("event_id" uuid NOT NULL DEFAULT uuid_generate_v4(), "integration" character varying(30) NOT NULL, "operation" character varying(40) NOT NULL, "kind" character varying(30) NOT NULL, "distributor_id" uuid, "linked" boolean NOT NULL DEFAULT true, "outcome" character varying(30) NOT NULL, "http_status" smallint, "duration_ms" integer, "ref_type" character varying(30), "ref_id" character varying(80), "error" text, "response_excerpt" text, "trace_id" character varying(64), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "CHK_integration_event_textos" CHECK (("error" IS NULL OR char_length("error") <= 300) AND ("response_excerpt" IS NULL OR char_length("response_excerpt") <= 1000)), CONSTRAINT "CHK_integration_event_resultado" CHECK ("outcome" IN (${RESULTADOS})), CONSTRAINT "CHK_integration_event_tipo" CHECK ("kind" IN (${TIPOS})), CONSTRAINT "CHK_integration_event_operacion" CHECK ("operation" IN (${OPERACIONES})), CONSTRAINT "CHK_integration_event_integracion" CHECK ("integration" IN (${INTEGRACIONES})), CONSTRAINT "PK_integration_event" PRIMARY KEY ("event_id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_integration_event_integracion" ON "integration_event" ("integration", "created_at" DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_integration_event_empresa" ON "integration_event" ("distributor_id", "integration", "created_at" DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_integration_event_tipo" ON "integration_event" ("kind", "created_at" DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_integration_event_traza" ON "integration_event" ("trace_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."IDX_integration_event_traza"`,
    );
    await queryRunner.query(`DROP INDEX "public"."IDX_integration_event_tipo"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_integration_event_empresa"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_integration_event_integracion"`,
    );
    await queryRunner.query(`DROP TABLE "integration_event"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_integration_call_minute_empresa"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_integration_call_minute_bucket"`,
    );
    await queryRunner.query(`DROP TABLE "integration_call_minute"`);
  }
}
