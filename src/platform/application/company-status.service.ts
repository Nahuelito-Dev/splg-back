import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DataSource, EntityManager } from 'typeorm';
import { CODIGOS_DE_ERROR, conCodigo } from '../../common/errors/con-codigo';
import {
  EVENTO_EMPRESA_SUSPENDIDA,
  EmpresaSuspendidaEvent,
} from '../../common/events/empresa-suspendida.event';
import { AccesoDeLaEmpresa } from '../access/acceso-de-la-empresa.service';
import {
  CompanyOperationalStatus,
  type CompanyStatusChangeDto,
  type CompanyStatusHistoryResponseDto,
} from '../dto/company-status.dto';

interface FilaEmpresa {
  status: string;
  owned_by_platform: boolean;
}

interface FilaDeHistorial {
  id: string;
  previous_status: string;
  new_status: string;
  reason: string;
  actor_user_id: string | null;
  actor_name: string;
  created_at: Date | string;
}

/** Nombre del actor cuando su cuenta no tiene nombre cargado. */
export const ACTOR_SIN_NOMBRE = 'Administrador general';

/**
 * La máquina de estados de la empresa, del lado de la plataforma. Sólo maneja
 * los tres estados que se ponen a mano; `past_due`, `restricted` y
 * `cancelled` son de la facturación (P5) y no se tocan desde acá.
 */
export const TRANSICIONES: Readonly<
  Record<CompanyOperationalStatus, readonly CompanyOperationalStatus[]>
> = {
  [CompanyOperationalStatus.ACTIVE]: [
    CompanyOperationalStatus.TRIAL,
    CompanyOperationalStatus.SUSPENDED,
  ],
  [CompanyOperationalStatus.TRIAL]: [
    CompanyOperationalStatus.ACTIVE,
    CompanyOperationalStatus.SUSPENDED,
  ],
  [CompanyOperationalStatus.SUSPENDED]: [
    CompanyOperationalStatus.ACTIVE,
    CompanyOperationalStatus.TRIAL,
  ],
};

function esManejable(estado: string): estado is CompanyOperationalStatus {
  return Object.prototype.hasOwnProperty.call(TRANSICIONES, estado);
}

/**
 * Valida el pase de `actual` a `siguiente` (409 con su código si no va). El
 * orden de las reglas fija qué código gana: primero si el estado actual es de
 * la facturación, después la empresa propia, el mismo estado y la transición.
 * Hoy la tabla une los tres estados entre sí; la última regla vale para cuando
 * se cierre algún camino (`tabla` existe para probarla).
 */
export function validarTransicion(
  actual: string,
  siguiente: CompanyOperationalStatus,
  propiaDeLaPlataforma: boolean,
  tabla: typeof TRANSICIONES = TRANSICIONES,
): CompanyOperationalStatus {
  if (!esManejable(actual)) {
    throw conCodigo(
      ConflictException,
      409,
      `La empresa está en un estado de facturación («${actual}») que no se cambia a mano`,
      CODIGOS_DE_ERROR.COMPANY_STATUS_NOT_MANAGEABLE,
    );
  }
  if (
    propiaDeLaPlataforma &&
    siguiente === CompanyOperationalStatus.SUSPENDED
  ) {
    throw conCodigo(
      ConflictException,
      409,
      'La empresa propia de la plataforma no se puede suspender',
      CODIGOS_DE_ERROR.PLATFORM_COMPANY_CANNOT_BE_SUSPENDED,
    );
  }
  if (actual === siguiente) {
    throw conCodigo(
      ConflictException,
      409,
      'La empresa ya está en ese estado',
      CODIGOS_DE_ERROR.COMPANY_STATUS_UNCHANGED,
    );
  }
  if (!tabla[actual].includes(siguiente)) {
    throw conCodigo(
      ConflictException,
      409,
      'Ese cambio de estado no está permitido',
      CODIGOS_DE_ERROR.COMPANY_STATUS_TRANSITION_INVALID,
    );
  }
  return actual;
}

/** `distributor.status` que refleja cada estado (el viejo enum sólo tiene dos). */
export function reflejoEnLaDistribuidora(
  estado: CompanyOperationalStatus,
): 'active' | 'suspended' {
  return estado === CompanyOperationalStatus.SUSPENDED ? 'suspended' : 'active';
}

function empresaInexistente(): NotFoundException {
  return conCodigo(
    NotFoundException,
    404,
    'La empresa no existe o está dada de baja',
    CODIGOS_DE_ERROR.COMPANY_NOT_FOUND,
  );
}

function aItem(fila: FilaDeHistorial) {
  return {
    id: fila.id,
    previousStatus: fila.previous_status,
    newStatus: fila.new_status as CompanyOperationalStatus,
    reason: fila.reason,
    actor: { id: fila.actor_user_id, name: fila.actor_name },
    createdAt: new Date(fila.created_at),
  };
}

/**
 * Estado de la empresa (suspender, reactivar, pasar a prueba) con motivo e
 * historial. Punto de verdad: `distributor_subscription.status` (D-P2);
 * `distributor.status` se escribe en la misma transacción como reflejo, para lo
 * que todavía lo lee (asserts de la distribuidora, empresa propia, conteos del
 * tablero). Nadie más cambia el estado: el ABM de la distribuidora lo rechaza
 * (`USE_COMPANY_STATUS_ENDPOINT`).
 */
@Injectable()
export class CompanyStatusService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly acceso: AccesoDeLaEmpresa,
    private readonly eventos: EventEmitter2,
  ) {}

  async cambiar(
    distributorId: string,
    siguiente: CompanyOperationalStatus,
    reason: string,
    actorUserId: string,
  ): Promise<CompanyStatusChangeDto> {
    const fila = await this.dataSource.transaction(async (manager) => {
      const empresa = await this.empresaBloqueada(manager, distributorId);
      const anterior = validarTransicion(
        empresa.status,
        siguiente,
        empresa.owned_by_platform,
      );
      const actor = await manager.query<Array<{ full_name: string | null }>>(
        'SELECT "full_name" FROM "user" WHERE "user_id" = $1',
        [actorUserId],
      );
      const actorName = actor[0]?.full_name?.trim() || ACTOR_SIN_NOMBRE;
      // Antes de escribir: sin esto no se cambia (ver `invalidarAntesDelCambio`).
      await this.acceso.invalidarAntesDelCambio(distributorId);
      await manager.query(
        'UPDATE "distributor_subscription" SET "status" = $2, "updated_at" = now() WHERE "distributor_id" = $1',
        [distributorId, siguiente],
      );
      await manager.query(
        'UPDATE "distributor" SET "status" = $2, "updatedAt" = now() WHERE "distributor_id" = $1',
        [distributorId, reflejoEnLaDistribuidora(siguiente)],
      );
      const [creada] = await manager.query<FilaDeHistorial[]>(
        `INSERT INTO "company_status_history" ("distributor_id", "previous_status", "new_status", "reason", "actor_user_id", "actor_name")
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING "company_status_history_id" AS id, "previous_status", "new_status", "reason", "actor_user_id", "actor_name", "created_at"`,
        [distributorId, anterior, siguiente, reason, actorUserId, actorName],
      );
      return creada;
    });
    // Ya confirmado: descarta lo calculado entre la primera invalidación y el commit.
    await this.acceso.invalidarConReintentos(distributorId);
    if (siguiente === CompanyOperationalStatus.SUSPENDED) {
      this.eventos.emit(
        EVENTO_EMPRESA_SUSPENDIDA,
        new EmpresaSuspendidaEvent(distributorId),
      );
    }
    return { status: siguiente, lastStatusChange: aItem(fila) };
  }

  async historial(
    distributorId: string,
    limit: number,
    offset: number,
  ): Promise<CompanyStatusHistoryResponseDto> {
    const [empresa] = await this.dataSource.query<Array<{ id: string }>>(
      'SELECT "distributor_id" AS id FROM "distributor" WHERE "distributor_id" = $1 AND "deletedAt" IS NULL',
      [distributorId],
    );
    if (!empresa) throw empresaInexistente();
    const [items, [cuenta]] = await Promise.all([
      this.dataSource.query<FilaDeHistorial[]>(
        `SELECT "company_status_history_id" AS id, "previous_status", "new_status", "reason", "actor_user_id", "actor_name", "created_at"
           FROM "company_status_history" WHERE "distributor_id" = $1
          ORDER BY "created_at" DESC, "company_status_history_id" DESC LIMIT $2 OFFSET $3`,
        [distributorId, limit, offset],
      ),
      this.dataSource.query<Array<{ total: string | number }>>(
        'SELECT COUNT(*) AS total FROM "company_status_history" WHERE "distributor_id" = $1',
        [distributorId],
      ),
    ]);
    return {
      items: items.map(aItem),
      total: Number(cuenta?.total ?? 0),
      limit,
      offset,
    };
  }

  /** La empresa vigente con su suscripción, bloqueadas hasta el commit (dos cambios a la vez se ordenan). */
  private async empresaBloqueada(
    manager: EntityManager,
    id: string,
  ): Promise<FilaEmpresa> {
    const rows = await manager.query<FilaEmpresa[]>(
      `SELECT s."status"::text AS status, d."owned_by_platform"
         FROM "distributor" d JOIN "distributor_subscription" s ON s."distributor_id" = d."distributor_id"
        WHERE d."distributor_id" = $1 AND d."deletedAt" IS NULL FOR UPDATE OF d, s`,
      [id],
    );
    if (!rows[0]) throw empresaInexistente();
    return rows[0];
  }
}
