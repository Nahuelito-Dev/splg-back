import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Leads de OrixTech: las distribuidoras interesadas en SPLG (`lead`), su
 * historial inmutable (`lead_event`) y las claves de idempotencia del alta
 * pública (`lead_ingest`). Son datos de la plataforma: no llevan tenant.
 * `lead.distributor_id` es la empresa creada desde el lead; `onboarding_id` no
 * tiene clave foránea hasta que exista la tabla de la alta guiada.
 */
export class LeadsDeOrixTech1795000000500 implements MigrationInterface {
  name = 'LeadsDeOrixTech1795000000500';

  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `CREATE TYPE "public"."lead_source" AS ENUM('landing_form', 'whatsapp', 'manual')`,
    );
    await q.query(
      `CREATE TYPE "public"."lead_status" AS ENUM('new', 'in_review', 'contacted', 'in_progress', 'won', 'customer', 'discarded')`,
    );
    await q.query(
      `CREATE TYPE "public"."lead_discard_reason" AS ENUM('not_interested', 'no_budget', 'duplicate', 'unreachable', 'out_of_scope', 'other')`,
    );
    await q.query(
      `CREATE TYPE "public"."lead_event_type" AS ENUM('created', 'status_changed', 'note', 'assigned', 'whatsapp_in', 'form_resubmitted', 'converted')`,
    );
    await q.query(
      `CREATE TYPE "public"."lead_ingest_outcome" AS ENUM('created', 'resubmitted')`,
    );

    await q.query(
      `CREATE TABLE "lead" (
        "lead_id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "source" "public"."lead_source" NOT NULL,
        "status" "public"."lead_status" NOT NULL DEFAULT 'new',
        "contact_name" character varying(120) NOT NULL,
        "company_name" character varying(160),
        "city" character varying(120),
        "drivers_count" integer,
        "orders_per_day" integer,
        "email" character varying(254),
        "phone" character varying(32),
        "message" text,
        "form_payload" jsonb NOT NULL DEFAULT '{}',
        "utm" jsonb,
        "assigned_to" uuid,
        "discard_reason" "public"."lead_discard_reason",
        "discard_note" character varying(300),
        "distributor_id" uuid,
        "onboarding_id" uuid,
        "dedupe_key" character varying(64),
        "last_activity_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "deleted_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_lead" PRIMARY KEY ("lead_id"),
        CONSTRAINT "CHK_lead_contacto" CHECK ("email" IS NOT NULL OR "phone" IS NOT NULL),
        CONSTRAINT "CHK_lead_nombre" CHECK (btrim("contact_name") <> ''),
        CONSTRAINT "CHK_lead_descartado" CHECK (("status" = 'discarded') = ("discard_reason" IS NOT NULL)),
        CONSTRAINT "CHK_lead_motivo_otro" CHECK ("discard_reason" IS DISTINCT FROM 'other' OR btrim(coalesce("discard_note", '')) <> ''),
        CONSTRAINT "CHK_lead_cliente" CHECK (("status" = 'customer') = ("distributor_id" IS NOT NULL)),
        CONSTRAINT "CHK_lead_choferes" CHECK ("drivers_count" IS NULL OR "drivers_count" BETWEEN 0 AND 10000),
        CONSTRAINT "CHK_lead_pedidos" CHECK ("orders_per_day" IS NULL OR "orders_per_day" BETWEEN 0 AND 100000),
        CONSTRAINT "CHK_lead_mensaje" CHECK ("message" IS NULL OR char_length("message") <= 2000),
        CONSTRAINT "CHK_lead_correo" CHECK ("email" IS NULL OR "email" = lower("email")),
        CONSTRAINT "CHK_lead_payload" CHECK (jsonb_typeof("form_payload") = 'object' AND ("utm" IS NULL OR jsonb_typeof("utm") = 'object'))
      )`,
    );
    await q.query(
      `ALTER TABLE "lead" ADD CONSTRAINT "FK_lead_responsable" FOREIGN KEY ("assigned_to") REFERENCES "user"("user_id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await q.query(
      `ALTER TABLE "lead" ADD CONSTRAINT "FK_lead_empresa" FOREIGN KEY ("distributor_id") REFERENCES "distributor"("distributor_id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    // Las pestañas del panel: por estado y por última actividad, sólo lo vigente.
    await q.query(
      `CREATE INDEX "IDX_lead_estado_actividad" ON "lead" ("status", "last_activity_at" DESC) WHERE "deleted_at" IS NULL`,
    );
    await q.query(
      `CREATE INDEX "IDX_lead_repetidos" ON "lead" ("dedupe_key") WHERE "dedupe_key" IS NOT NULL`,
    );
    await q.query(
      `CREATE INDEX "IDX_lead_correo" ON "lead" ("email") WHERE "email" IS NOT NULL`,
    );
    await q.query(
      `CREATE INDEX "IDX_lead_telefono" ON "lead" ("phone") WHERE "phone" IS NOT NULL`,
    );

    await q.query(
      `CREATE TABLE "lead_event" (
        "event_id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "lead_id" uuid NOT NULL,
        "type" "public"."lead_event_type" NOT NULL,
        "from_status" "public"."lead_status",
        "to_status" "public"."lead_status",
        "note" text,
        "payload" jsonb,
        "actor_user_id" uuid,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_lead_event" PRIMARY KEY ("event_id"),
        CONSTRAINT "CHK_lead_event_nota" CHECK ("note" IS NULL OR char_length("note") <= 2000)
      )`,
    );
    await q.query(
      `ALTER TABLE "lead_event" ADD CONSTRAINT "FK_lead_event_lead" FOREIGN KEY ("lead_id") REFERENCES "lead"("lead_id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await q.query(
      `ALTER TABLE "lead_event" ADD CONSTRAINT "FK_lead_event_actor" FOREIGN KEY ("actor_user_id") REFERENCES "user"("user_id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await q.query(
      `CREATE INDEX "IDX_lead_event_lead" ON "lead_event" ("lead_id", "created_at" DESC)`,
    );
    // Sólo se agrega: ni UPDATE ni DELETE (como la bitácora de envases).
    await q.query(
      `CREATE FUNCTION "lead_event_inmutable"() RETURNS trigger AS $$
       BEGIN
         RAISE EXCEPTION 'El historial de un lead es de sólo escritura: no se modifica ni se borra';
       END;
       $$ LANGUAGE plpgsql`,
    );
    await q.query(
      `CREATE TRIGGER "TRG_lead_event_inmutable" BEFORE UPDATE OR DELETE ON "lead_event" FOR EACH ROW EXECUTE FUNCTION "lead_event_inmutable"()`,
    );

    await q.query(
      `CREATE TABLE "lead_ingest" (
        "idempotency_key" uuid NOT NULL,
        "body_hash" character varying(64) NOT NULL,
        "outcome" "public"."lead_ingest_outcome" NOT NULL,
        "lead_id" uuid NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_lead_ingest" PRIMARY KEY ("idempotency_key")
      )`,
    );
    await q.query(
      `ALTER TABLE "lead_ingest" ADD CONSTRAINT "FK_lead_ingest_lead" FOREIGN KEY ("lead_id") REFERENCES "lead"("lead_id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "lead_ingest"`);
    await q.query(`DROP TRIGGER "TRG_lead_event_inmutable" ON "lead_event"`);
    await q.query(`DROP FUNCTION "lead_event_inmutable"()`);
    await q.query(`DROP TABLE "lead_event"`);
    await q.query(`DROP TABLE "lead"`);
    await q.query(`DROP TYPE "public"."lead_ingest_outcome"`);
    await q.query(`DROP TYPE "public"."lead_event_type"`);
    await q.query(`DROP TYPE "public"."lead_discard_reason"`);
    await q.query(`DROP TYPE "public"."lead_status"`);
    await q.query(`DROP TYPE "public"."lead_source"`);
  }
}
