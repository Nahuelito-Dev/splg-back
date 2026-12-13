import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Cola de correos (`email_outbox`): cada correo que el sistema tiene que mandar
 * queda guardado antes de salir y un trabajador lo entrega con reintentos. El
 * enlace de un correo con credencial no se guarda: la fila lleva la plantilla y
 * el enlace se regenera al enviar.
 */
export class ColaDeCorreos1795000000360 implements MigrationInterface {
  name = 'ColaDeCorreos1795000000360';

  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `CREATE TABLE "email_outbox" (
        "email_outbox_id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "distributor_id" uuid,
        "type" character varying(60) NOT NULL,
        "template" character varying(60),
        "params" jsonb,
        "credential" boolean NOT NULL DEFAULT false,
        "recipient_email" character varying(254),
        "recipient_masked" character varying(120) NOT NULL,
        "recipient_user_id" uuid,
        "subject" character varying(200) NOT NULL,
        "html" text,
        "text" text,
        "status" character varying(10) NOT NULL DEFAULT 'pending',
        "priority" smallint NOT NULL DEFAULT 1,
        "attempts" integer NOT NULL DEFAULT 0,
        "max_attempts" smallint NOT NULL DEFAULT 8,
        "next_attempt_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "locked_until" TIMESTAMP WITH TIME ZONE,
        "lock_token" uuid,
        "expires_at" TIMESTAMP WITH TIME ZONE,
        "last_error" character varying(300),
        "last_error_kind" character varying(20),
        "attempt_log" jsonb NOT NULL DEFAULT '[]',
        "provider_message_id" character varying(100),
        "dedupe_key" character varying(200) NOT NULL,
        "manual_resends" smallint NOT NULL DEFAULT 0,
        "admin_notification_id" uuid,
        "related_order_id" uuid,
        "trace_id" character varying(64),
        "discard_reason" character varying(30),
        "discarded_by" uuid,
        "resent_by" uuid,
        "resent_at" TIMESTAMP WITH TIME ZONE,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "sent_at" TIMESTAMP WITH TIME ZONE,
        "closed_at" TIMESTAMP WITH TIME ZONE,
        "body_purged_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_email_outbox" PRIMARY KEY ("email_outbox_id"),
        CONSTRAINT "CHK_email_outbox_estado" CHECK ("status" IN ('pending', 'sent', 'failed', 'discarded')),
        CONSTRAINT "CHK_email_outbox_prioridad" CHECK ("priority" BETWEEN 0 AND 2),
        CONSTRAINT "CHK_email_outbox_intentos" CHECK ("attempts" >= 0),
        CONSTRAINT "CHK_email_outbox_max_intentos" CHECK ("max_attempts" BETWEEN 1 AND 20),
        CONSTRAINT "CHK_email_outbox_reenvios" CHECK ("manual_resends" >= 0),
        CONSTRAINT "CHK_email_outbox_params" CHECK ("params" IS NULL OR jsonb_typeof("params") = 'object'),
        CONSTRAINT "CHK_email_outbox_credencial" CHECK (NOT "credential" OR ("html" IS NULL AND "template" IS NOT NULL)),
        CONSTRAINT "CHK_email_outbox_contenido" CHECK ("html" IS NOT NULL OR "template" IS NOT NULL OR "body_purged_at" IS NOT NULL),
        CONSTRAINT "CHK_email_outbox_destino" CHECK ("recipient_email" IS NOT NULL OR "body_purged_at" IS NOT NULL),
        CONSTRAINT "CHK_email_outbox_tipo_de_error" CHECK ("last_error_kind" IS NULL OR "last_error_kind" IN ('rate_limited', 'provider_down', 'timeout', 'invalid_recipient', 'rejected', 'config', 'render', 'unknown')),
        CONSTRAINT "CHK_email_outbox_motivo" CHECK ("discard_reason" IS NULL OR "discard_reason" IN ('expired', 'manual', 'not_configured', 'superseded')),
        CONSTRAINT "CHK_email_outbox_descartado" CHECK ("status" <> 'discarded' OR "discard_reason" IS NOT NULL),
        CONSTRAINT "CHK_email_outbox_enviado" CHECK ("status" <> 'sent' OR "sent_at" IS NOT NULL),
        CONSTRAINT "CHK_email_outbox_vigencia" CHECK ("status" <> 'pending' OR "expires_at" IS NOT NULL)
      )`,
    );
    await q.query(
      `ALTER TABLE "email_outbox" ADD CONSTRAINT "FK_email_outbox_distribuidora" FOREIGN KEY ("distributor_id") REFERENCES "distributor"("distributor_id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await q.query(
      `ALTER TABLE "email_outbox" ADD CONSTRAINT "FK_email_outbox_destinatario" FOREIGN KEY ("recipient_user_id") REFERENCES "user"("user_id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await q.query(
      `ALTER TABLE "email_outbox" ADD CONSTRAINT "FK_email_outbox_aviso_admin" FOREIGN KEY ("admin_notification_id") REFERENCES "admin_notification"("notification_id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await q.query(
      `ALTER TABLE "email_outbox" ADD CONSTRAINT "FK_email_outbox_pedido" FOREIGN KEY ("related_order_id") REFERENCES "order"("order_id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await q.query(
      `ALTER TABLE "email_outbox" ADD CONSTRAINT "FK_email_outbox_descartado_por" FOREIGN KEY ("discarded_by") REFERENCES "user"("user_id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await q.query(
      `ALTER TABLE "email_outbox" ADD CONSTRAINT "FK_email_outbox_reenviado_por" FOREIGN KEY ("resent_by") REFERENCES "user"("user_id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await q.query(
      `CREATE UNIQUE INDEX "UQ_email_outbox_dedupe" ON "email_outbox" ("dedupe_key")`,
    );
    // El turno del trabajador: sólo lo que espera salir.
    await q.query(
      `CREATE INDEX "IDX_email_outbox_turno" ON "email_outbox" ("priority", "next_attempt_at") WHERE "status" = 'pending'`,
    );
    await q.query(
      `CREATE INDEX "IDX_email_outbox_empresa" ON "email_outbox" ("distributor_id", "status", "created_at" DESC)`,
    );
    await q.query(
      `CREATE INDEX "IDX_email_outbox_plataforma" ON "email_outbox" ("status", "created_at" DESC) WHERE "distributor_id" IS NULL`,
    );
    await q.query(
      `CREATE INDEX "IDX_email_outbox_pedido" ON "email_outbox" ("related_order_id")`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "email_outbox"`);
  }
}
