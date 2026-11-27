import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Consentimiento a los términos y a la privacidad (`user_consent`, Ley
 * 25.326): una fila por documento aceptado al registrarse, con la versión, la
 * fecha, la IP y el agente.
 *
 *  - `UQ_user_consent_documento`: un usuario acepta una versión de un documento
 *    una sola vez.
 *  - `CHK_user_consent_tipo`: el documento es `TERMS` o `PRIVACY`.
 *  - La FK al usuario es `RESTRICT`: el consentimiento no se borra nunca (es el
 *    registro de un hecho, sin borrado lógico).
 *
 * Generada con `migration:generate` y depurada a mano: el diff contra la base
 * compartida traía cambios ajenos de `insurance_installment` que no son de esta
 * tanda. El mapa de auditoría va en la migración siguiente.
 */
export class ConsentimientoDeUsuario1795000000270
  implements MigrationInterface
{
  name = 'ConsentimientoDeUsuario1795000000270';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "user_consent" ("consent_id" uuid NOT NULL DEFAULT uuid_generate_v4(), "user_id" uuid NOT NULL, "document_type" character varying(10) NOT NULL, "version" character varying(40) NOT NULL, "accepted_at" TIMESTAMP WITH TIME ZONE NOT NULL, "ip" character varying(45), "user_agent" character varying(255), CONSTRAINT "CHK_user_consent_tipo" CHECK ("document_type" IN ('TERMS', 'PRIVACY')), CONSTRAINT "PK_user_consent" PRIMARY KEY ("consent_id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_user_consent_documento" ON "user_consent" ("user_id", "document_type", "version") `,
    );
    await queryRunner.query(
      `ALTER TABLE "user_consent" ADD CONSTRAINT "FK_user_consent_usuario" FOREIGN KEY ("user_id") REFERENCES "user"("user_id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "user_consent" DROP CONSTRAINT "FK_user_consent_usuario"`,
    );
    await queryRunner.query(`DROP INDEX "public"."UQ_user_consent_documento"`);
    await queryRunner.query(`DROP TABLE "user_consent"`);
  }
}
