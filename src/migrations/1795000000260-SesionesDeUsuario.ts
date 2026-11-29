import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Sesiones de usuario (`user_session`): una fila por dispositivo, que se reusa
 * en cada ingreso (`POST /v3/auth/session`) y se cierra al salir
 * (`POST /v3/auth/logout`) o a los 30 días sin uso.
 *
 *  - `UQ_user_session_abierta` (único parcial): una sola sesión abierta por
 *    usuario, aplicación y dispositivo. Un `device_id` vacío es «el cliente no
 *    mandó ninguno»: una sesión por usuario y aplicación.
 *  - Los CHECK repiten en la base lo que valida la aplicación: el origen es una
 *    de las tres aplicaciones, el motivo va junto con el cierre y es uno de los
 *    tres, y el vencimiento es posterior al último uso.
 *
 * La tabla no entra en la auditoría por triggers (`TABLAS_EXCLUIDAS`): el
 * ingreso y la salida quedan en la auditoría de sesión. Por eso esta migración
 * no toca el mapa de auditoría.
 */
export class SesionesDeUsuario1795000000260 implements MigrationInterface {
  name = 'SesionesDeUsuario1795000000260';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "user_session" ("session_id" uuid NOT NULL DEFAULT uuid_generate_v4(), "user_id" uuid NOT NULL, "client_source" character varying(20) NOT NULL, "device_id" character varying(128) NOT NULL DEFAULT '', "created_at" TIMESTAMP WITH TIME ZONE NOT NULL, "last_seen_at" TIMESTAMP WITH TIME ZONE NOT NULL, "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL, "auth_time" TIMESTAMP WITH TIME ZONE, "closed_at" TIMESTAMP WITH TIME ZONE, "close_reason" character varying(20), "ip" character varying(45), "user_agent" character varying(255), CONSTRAINT "CHK_user_session_vigencia" CHECK ("expires_at" > "last_seen_at"), CONSTRAINT "CHK_user_session_motivo" CHECK ("close_reason" IS NULL OR "close_reason" IN ('logout', 'logout_all', 'expired')), CONSTRAINT "CHK_user_session_cierre" CHECK (("closed_at" IS NULL) = ("close_reason" IS NULL)), CONSTRAINT "CHK_user_session_origen" CHECK ("client_source" IN ('panel-app', 'customer-app', 'delivery-app')), CONSTRAINT "PK_user_session" PRIMARY KEY ("session_id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_user_session_usuario" ON "user_session" ("user_id") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_user_session_abierta" ON "user_session" ("user_id", "client_source", "device_id") WHERE "closed_at" IS NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_session" ADD CONSTRAINT "FK_user_session_usuario" FOREIGN KEY ("user_id") REFERENCES "user"("user_id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "user_session" DROP CONSTRAINT "FK_user_session_usuario"`,
    );
    await queryRunner.query(`DROP INDEX "public"."UQ_user_session_abierta"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_user_session_usuario"`);
    await queryRunner.query(`DROP TABLE "user_session"`);
  }
}
