import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { AuditActionTypeId } from '../entities/audit-action-type.entity';

/** Por dónde entró: las apps o el panel (`POST /v3/auth/session` con el origen del panel). */
export type CanalDeIngreso = 'app' | 'panel';

export interface IngresoAuditado {
  ok: boolean;
  email: string;
  canal: CanalDeIngreso;
  /** Cabecera `X-Client-Source`. */
  origen: string | null;
  ip: string | null;
  /** Por qué falló (texto fijo, nunca el mensaje de Firebase). Sólo si `!ok`. */
  motivo?: string;
}

/** Una salida: el usuario cerró su sesión (`POST /v3/auth/logout`). */
export interface SalidaAuditada {
  userId: string;
  email: string;
  canal: CanalDeIngreso;
  /** Cabecera `X-Client-Source`. */
  origen: string | null;
  ip: string | null;
  /** Salió de todos sus dispositivos (`revokeAll`). */
  todosLosDispositivos: boolean;
  /**
   * Por qué terminó, si no fue el usuario: `replaced` cuando un ingreso en otro
   * navegador o dispositivo cerró esta sesión (sesión única).
   */
  motivo?: string;
}

interface CuentaDelIngreso {
  user_id: string;
  distributor_id: string | null;
}

/**
 * Asienta en la auditoría los ingresos y las salidas de la sesión: entidad
 * `Sesion`, acción `Ingreso`, `Ingreso fallido` o `Salida`. El detalle lleva el email, el canal, el origen
 * y el motivo; nunca la contraseña ni el token.
 *
 *  - Ingreso correcto: a nombre de la cuenta, con la distribuidora de su perfil
 *    de admin o chofer; `record_id` es su id.
 *  - Ingreso fallido: sin usuario (no se le atribuye al dueño de la cuenta
 *    el intento de un tercero); `record_id` es el email intentado. Si la cuenta
 *    existe, su id va en el detalle `cuenta` y el asiento queda en su
 *    distribuidora, para que el admin vea los intentos contra sus cuentas.
 *
 *  - Salida (`POST /v3/auth/logout`): a nombre de la cuenta, igual que el
 *    ingreso correcto; el detalle `alcance` dice si salió de todos sus
 *    dispositivos.
 */
@Injectable()
export class SesionAuditService {
  private readonly logger = new Logger(SesionAuditService.name);

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** Nunca rompe el ingreso: si la auditoría falla, se registra en el log. */
  async registrarIngreso(ingreso: IngresoAuditado): Promise<void> {
    const email = ingreso.email.trim().slice(0, 200);
    try {
      const [cuenta] = await this.dataSource.query<CuentaDelIngreso[]>(
        `SELECT u.user_id,
                COALESCE(
                  (SELECT a.distributor_id FROM "admin" a WHERE a.user_id = u.user_id),
                  (SELECT d.distributor_id FROM "delivery" d WHERE d.user_id = u.user_id)
                ) AS distributor_id
           FROM "user" u WHERE lower(u.email) = lower($1::text) LIMIT 1`,
        [email],
      );
      const detalles = [
        { field: 'email', value: email },
        { field: 'canal', value: ingreso.canal },
        { field: 'origen', value: ingreso.origen?.slice(0, 60) ?? null },
        ...(ingreso.ok
          ? []
          : [
              { field: 'motivo', value: ingreso.motivo ?? null },
              { field: 'cuenta', value: cuenta?.user_id ?? null },
            ]),
      ].filter((d) => d.value !== null);
      const aNombreDeLaCuenta = ingreso.ok && cuenta;
      await this.dataSource.query(
        `WITH cabecera AS (
           INSERT INTO "audit"
             ("audit_id", "action_type_id", "user_id", "distributor_id",
              "entity", "record_id", "ip", "source", "app_name")
           VALUES ($1::uuid, $2::smallint, $3::uuid, $4::uuid, 'Sesion',
                   $5::text, $6::text, 'app',
                   left(current_setting('application_name'), 63))
         )
         INSERT INTO "audit_detail" ("audit_detail_id", "audit_id", "field", "new_value")
         SELECT gen_random_uuid(), $1::uuid, d.field, d.value
           FROM jsonb_to_recordset($7::jsonb) AS d(field text, value text)`,
        [
          randomUUID(),
          ingreso.ok ? AuditActionTypeId.LOGIN : AuditActionTypeId.LOGIN_FAILED,
          aNombreDeLaCuenta ? cuenta.user_id : null,
          cuenta?.distributor_id ?? null,
          aNombreDeLaCuenta ? cuenta.user_id : email.slice(0, 64),
          ingreso.ip?.slice(0, 45) ?? null,
          JSON.stringify(detalles),
        ],
      );
    } catch (error) {
      this.logger.error(
        `No se pudo asentar el ingreso: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Nunca rompe la salida: si la auditoría falla, se registra en el log. */
  async registrarSalida(salida: SalidaAuditada): Promise<void> {
    try {
      const [cuenta] = await this.dataSource.query<CuentaDelIngreso[]>(
        `SELECT u.user_id,
                COALESCE(
                  (SELECT a.distributor_id FROM "admin" a WHERE a.user_id = u.user_id),
                  (SELECT d.distributor_id FROM "delivery" d WHERE d.user_id = u.user_id)
                ) AS distributor_id
           FROM "user" u WHERE u.user_id = $1::uuid LIMIT 1`,
        [salida.userId],
      );
      const detalles = [
        { field: 'email', value: salida.email.trim().slice(0, 200) },
        { field: 'canal', value: salida.canal },
        { field: 'origen', value: salida.origen?.slice(0, 60) ?? null },
        {
          field: 'alcance',
          value: salida.todosLosDispositivos
            ? 'todos los dispositivos'
            : 'este dispositivo',
        },
        { field: 'motivo', value: salida.motivo?.slice(0, 60) ?? null },
      ].filter((d) => d.value !== null);
      await this.dataSource.query(
        `WITH cabecera AS (
           INSERT INTO "audit"
             ("audit_id", "action_type_id", "user_id", "distributor_id",
              "entity", "record_id", "ip", "source", "app_name")
           VALUES ($1::uuid, $2::smallint, $3::uuid, $4::uuid, 'Sesion',
                   $5::text, $6::text, 'app',
                   left(current_setting('application_name'), 63))
         )
         INSERT INTO "audit_detail" ("audit_detail_id", "audit_id", "field", "new_value")
         SELECT gen_random_uuid(), $1::uuid, d.field, d.value
           FROM jsonb_to_recordset($7::jsonb) AS d(field text, value text)`,
        [
          randomUUID(),
          AuditActionTypeId.LOGOUT,
          salida.userId,
          cuenta?.distributor_id ?? null,
          salida.userId,
          salida.ip?.slice(0, 45) ?? null,
          JSON.stringify(detalles),
        ],
      );
    } catch (error) {
      this.logger.error(
        `No se pudo asentar la salida: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
