/**
 * Trigger que deja una tarea de mantenimiento nueva al final de su columna del
 * tablero cuando el insert no trae `board_position`. Lo crea la migración
 * `PosicionesDelTableroSerializadas1795000000150` (que no exporta el SQL); el
 * esquema sincronizado desde las entidades no lo trae y los fixtures que
 * insertan tareas directo fallarían por la columna NOT NULL. Es la misma regla
 * (sólo el insert; el movimiento por el tablero fija su posición él mismo).
 */
const COLUMNA = (t: string) =>
  `CASE WHEN ${t}."status" = 'overdue' THEN CASE WHEN ${t}."scheduled_at" IS NULL THEN 'forecast' ELSE 'scheduled' END ELSE ${t}."status"::text END`;

export const sentenciasDeLaPosicionDelTablero = (): string[] => [
  `CREATE OR REPLACE FUNCTION maintenance_task_posicion_al_final() RETURNS trigger LANGUAGE plpgsql AS $$
   DECLARE
     columna text := ${COLUMNA('NEW')};
   BEGIN
     IF NEW."board_position" IS NOT NULL THEN
       RETURN NEW;
     END IF;
     PERFORM pg_advisory_xact_lock(hashtextextended('fleet-board:' || NEW."distributor_id"::text, 0));
     SELECT coalesce(max(t."board_position"), 0) + 1024
       INTO NEW."board_position"
       FROM "maintenance_task" t
      WHERE t."distributor_id" = NEW."distributor_id"
        AND t."task_id" <> NEW."task_id"
        AND ${COLUMNA('t')} = columna;
     RETURN NEW;
   END $$`,
  `DROP TRIGGER IF EXISTS "TRG_maintenance_task_posicion_al_final" ON "maintenance_task"`,
  `CREATE TRIGGER "TRG_maintenance_task_posicion_al_final" BEFORE INSERT ON "maintenance_task" FOR EACH ROW EXECUTE FUNCTION maintenance_task_posicion_al_final()`,
];
