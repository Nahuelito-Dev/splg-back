import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Un mensaje de texto puede llevar, en `payload`, sólo la acción que el
 * cliente tocó (`{ "action": "<clave>" }`); cualquier otro dato sigue
 * prohibido. `CHK_message_payload_texto` pasa de «sin payload» a «sin payload,
 * o un objeto con la única clave `action` de tipo texto».
 *
 * Sólo cambia una restricción: no hay columnas nuevas, así que el mapa de
 * auditoría no se toca.
 */
export class PayloadDeAccionEnElMensaje1795000000320
  implements MigrationInterface
{
  name = 'PayloadDeAccionEnElMensaje1795000000320';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "message" DROP CONSTRAINT "CHK_message_payload_texto"`,
    );
    await queryRunner.query(
      `ALTER TABLE "message" ADD CONSTRAINT "CHK_message_payload_texto" CHECK ("kind" <> 'text' OR "payload" IS NULL OR (jsonb_typeof("payload") = 'object' AND "payload" ? 'action' AND jsonb_typeof("payload" -> 'action') = 'string' AND ("payload" - 'action') = '{}'::jsonb))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Los mensajes son inmutables (trigger message_inmutable) y el botón que tocó
    // el cliente es parte de la conversación: no se borra para volver atrás.
    // Si ya hay mensajes de acción, la reversión se corta y se corrige hacia adelante.
    const conAccion = (await queryRunner.query(
      `SELECT 1 FROM "message" WHERE "kind" = 'text' AND "payload" IS NOT NULL LIMIT 1`,
    )) as unknown[];
    if (conAccion.length > 0) {
      throw new Error(
        'No se puede revertir: hay mensajes con la acción del botón del cliente; corregí hacia adelante',
      );
    }
    await queryRunner.query(
      `ALTER TABLE "message" DROP CONSTRAINT "CHK_message_payload_texto"`,
    );
    await queryRunner.query(
      `ALTER TABLE "message" ADD CONSTRAINT "CHK_message_payload_texto" CHECK ("kind" <> 'text' OR "payload" IS NULL)`,
    );
  }
}
