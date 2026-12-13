import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { AuditoriaDeDatos } from '../../audit/data/auditoria-de-datos';
import { AuditActionTypeId } from '../../audit/entities/audit-action-type.entity';
import { conCodigo } from '../../common/errors/con-codigo';
import { errorMessage } from '../../common/errors/error-message';
import { ContextoDeTraza } from '../../common/traza/contexto-de-traza';
import { DistributorService } from '../../distributor/distributor.service';
import { AccesoDeLaEmpresa } from '../../platform/access/acceso-de-la-empresa.service';
import { RedisService } from '../../redis/redis.service';
import { CATALOGO, ProcessName } from '../domain/process-catalog';
import {
  corridaManual,
  esPausable,
  moduloDelProceso,
  recorreEmpresas,
} from '../domain/process-operation';
import { EmpresasParaProceso } from '../empresas-para-proceso';
import { EstadoPorEmpresaService } from '../por-empresa/estado-por-empresa.service';
import { conCorridaManual } from '../process-run.context';
import { ProcessRunService } from '../process-run.service';
import type {
  PauseProcessDto,
  ProcessControlResponseDto,
  RunAcceptedResponseDto,
} from './dto/process-control.dto';
import { PausasDeProcesos } from './pausas-de-procesos';
import { ProcesosEjecutables } from './procesos-ejecutables';

/** Códigos de error del control de procesos (DISENO-OBSERVABILIDAD §7.1). */
export const CODIGOS_DE_CONTROL = {
  PROCESS_NOT_PAUSABLE: 'PROCESS_NOT_PAUSABLE',
  PROCESS_NOT_PAUSED: 'PROCESS_NOT_PAUSED',
  PAUSE_UNTIL_NOT_FUTURE: 'PAUSE_UNTIL_NOT_FUTURE',
  PROCESS_NOT_RUNNABLE: 'PROCESS_NOT_RUNNABLE',
  PROCESS_ALREADY_RUNNING: 'PROCESS_ALREADY_RUNNING',
  PROCESS_PAUSED: 'PROCESS_PAUSED',
  PROCESS_RUN_COOLDOWN: 'PROCESS_RUN_COOLDOWN',
  MODULE_DISABLED_FOR_COMPANY: 'MODULE_DISABLED_FOR_COMPANY',
  CIRCUIT_NOT_OPEN: 'CIRCUIT_NOT_OPEN',
  COMPANY_NOT_FOUND: 'COMPANY_NOT_FOUND',
} as const;

const SIN_EMPRESA = '00000000-0000-0000-0000-000000000000';

interface FilaDeControl {
  process: ProcessName;
  distributor_id: string | null;
  reason: string;
  public_message: string | null;
  paused_until: Date | null;
  updated_by: string;
  updated_at: Date;
}

class DemasiadasCorridas extends HttpException {
  constructor(respuesta: object) {
    super(respuesta, 429);
  }
}

/**
 * Las acciones de la plataforma sobre los procesos automáticos
 * (DISENO-OBSERVABILIDAD §6): pausar y reanudar (el proceso entero o una
 * empresa), correr ahora, reintentar una empresa y cerrar su cortacircuito.
 * Todas son de un super admin y quedan en `audit_log` (actividad de la
 * plataforma); la pausa, además, en la auditoría de datos por triggers.
 */
@Injectable()
export class ControlDeProcesos {
  /** Entre dos corridas manuales del mismo proceso. */
  static readonly ENFRIAMIENTO_SEG = 60;
  /** Cuánto se espera a que la corrida pedida quede abierta antes de responder. */
  static readonly ESPERA_APERTURA_MS = 1_500;

  private readonly logger = new Logger(ControlDeProcesos.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly pausas: PausasDeProcesos,
    private readonly ejecutables: ProcesosEjecutables,
    private readonly distribuidoras: DistributorService,
    private readonly acceso: AccesoDeLaEmpresa,
    private readonly redis: RedisService,
    private readonly corridas: ProcessRunService,
    private readonly estadoPorEmpresa: EstadoPorEmpresaService,
  ) {}

  static claveDeEnfriamiento(proceso: ProcessName): string {
    return `process-run:cooldown:${proceso}`;
  }

  /** Pausa el proceso entero o una empresa: crea la pausa o reemplaza la vigente. */
  async pausar(
    proceso: ProcessName,
    dto: PauseProcessDto,
    actorUserId: string,
    ahora: Date = new Date(),
  ): Promise<ProcessControlResponseDto> {
    const titulo = CATALOGO[proceso].title;
    if (!esPausable(proceso)) {
      throw conCodigo(
        BadRequestException,
        400,
        `«${titulo}» es un proceso de la propia plataforma y no se puede pausar`,
        CODIGOS_DE_CONTROL.PROCESS_NOT_PAUSABLE,
      );
    }
    const distributorId = dto.distributorId ?? null;
    if (distributorId && !recorreEmpresas(proceso)) {
      throw conCodigo(
        BadRequestException,
        400,
        `«${titulo}» no se puede pausar para una sola empresa: se pausa entero`,
        CODIGOS_DE_CONTROL.PROCESS_NOT_PAUSABLE,
      );
    }
    const hasta = dto.until ? new Date(dto.until) : null;
    if (hasta && hasta.getTime() <= ahora.getTime()) {
      throw conCodigo(
        BadRequestException,
        400,
        'El vencimiento de la pausa tiene que ser una fecha futura',
        CODIGOS_DE_CONTROL.PAUSE_UNTIL_NOT_FUTURE,
      );
    }
    if (distributorId) await this.empresa(distributorId);
    const filas = await this.dataSource.query<FilaDeControl[]>(
      `INSERT INTO "process_control" AS c
         ("process", "distributor_id", "paused", "reason", "public_message", "paused_until", "updated_by")
       VALUES ($1, $2, true, $3, $4, $5, $6)
       ON CONFLICT ("process", (COALESCE("distributor_id", '${SIN_EMPRESA}'::uuid))) WHERE "deleted_at" IS NULL
       DO UPDATE SET "paused" = true, "reason" = EXCLUDED."reason",
                     "public_message" = EXCLUDED."public_message",
                     "paused_until" = EXCLUDED."paused_until",
                     "updated_by" = EXCLUDED."updated_by", "updated_at" = now()
       RETURNING c."process", c."distributor_id", c."reason", c."public_message", c."paused_until", c."updated_by", c."updated_at"`,
      [
        proceso,
        distributorId,
        dto.reason,
        dto.publicMessage ?? null,
        hasta,
        actorUserId,
      ],
    );
    this.pausas.invalidar();
    return aDto(filas[0]);
  }

  /** Reanuda: baja lógica de la pausa. 404 si no estaba en pausa. */
  async reanudar(
    proceso: ProcessName,
    distributorId: string | null,
    actorUserId: string,
  ): Promise<void> {
    const filas = await this.dataSource.query<
      Array<{ paused_until: Date | null }>
    >(
      `WITH vigente AS (
         SELECT "control_id", "paused_until" FROM "process_control"
          WHERE "process" = $1 AND "distributor_id" IS NOT DISTINCT FROM $2 AND "deleted_at" IS NULL
          FOR UPDATE)
       UPDATE "process_control" c
          SET "deleted_at" = now(), "updated_at" = now(), "updated_by" = $3
         FROM vigente v
        WHERE c."control_id" = v."control_id"
       RETURNING v."paused_until"`,
      [proceso, distributorId, actorUserId],
    );
    this.pausas.invalidar();
    // `UPDATE … RETURNING` por `query` devuelve `[filas, cantidad]`.
    const cerradas = (Array.isArray(filas[0]) ? filas[0] : filas) as Array<{
      paused_until: Date | null;
    }>;
    const regia = cerradas.some(
      (f) =>
        f.paused_until === null ||
        new Date(f.paused_until).getTime() > Date.now(),
    );
    if (!regia) {
      throw conCodigo(
        NotFoundException,
        404,
        distributorId
          ? 'Esa empresa no tiene el proceso en pausa'
          : 'El proceso no está en pausa',
        CODIGOS_DE_CONTROL.PROCESS_NOT_PAUSED,
      );
    }
  }

  /**
   * Corre el proceso ahora (o reintenta una empresa) en segundo plano, por el
   * mismo método que el cron: mismo cerrojo y mismo registro. Responde con el
   * id de la corrida, que queda `manual`, con quién la pidió y con la traza
   * del pedido. El pedido (quién, proceso, empresa, motivo y corrida) queda
   * en la auditoría de datos como alta de una `ProcessRun`.
   */
  async correr(
    proceso: ProcessName,
    distributorId: string | null,
    actorUserId: string,
    motivo: string | null = null,
    ahora: Date = new Date(),
  ): Promise<RunAcceptedResponseDto> {
    const titulo = CATALOGO[proceso].title;
    const modo = corridaManual(proceso);
    const correr = this.ejecutables.de(proceso);
    if (modo === 'no' || !correr) {
      throw conCodigo(
        BadRequestException,
        400,
        `«${titulo}» no se puede correr a mano`,
        CODIGOS_DE_CONTROL.PROCESS_NOT_RUNNABLE,
      );
    }
    if (distributorId && modo !== 'empresa') {
      throw conCodigo(
        BadRequestException,
        400,
        `«${titulo}» no se puede reintentar para una sola empresa: se corre entero`,
        CODIGOS_DE_CONTROL.PROCESS_NOT_RUNNABLE,
      );
    }
    if (distributorId) {
      await this.empresa(distributorId);
      const modulo = moduloDelProceso(proceso);
      if (
        modulo &&
        !(await this.acceso.calcular(distributorId)).modulos.has(modulo)
      ) {
        throw conCodigo(
          ConflictException,
          409,
          'La empresa no tiene habilitado el módulo de este proceso',
          CODIGOS_DE_CONTROL.MODULE_DISABLED_FOR_COMPANY,
        );
      }
    }
    const enfriamiento = ControlDeProcesos.claveDeEnfriamiento(proceso);
    if (await this.redis.get(enfriamiento)) throw this.enfriando(titulo);
    this.pausas.invalidar();
    if (
      (await this.pausas.delProceso(proceso, ahora)) ||
      (distributorId &&
        (await this.pausas.deLaEmpresa(proceso, distributorId, ahora)))
    ) {
      throw conCodigo(
        ConflictException,
        409,
        distributorId
          ? `«${titulo}» está en pausa (el proceso o esa empresa): reanudalo antes de correrlo`
          : `«${titulo}» está en pausa: reanudalo antes de correrlo`,
        CODIGOS_DE_CONTROL.PROCESS_PAUSED,
      );
    }
    if (await this.corridas.estaCorriendo(proceso, ahora)) {
      throw conCodigo(
        ConflictException,
        409,
        `«${titulo}» ya está corriendo: esperá a que termine`,
        CODIGOS_DE_CONTROL.PROCESS_ALREADY_RUNNING,
      );
    }
    if (
      !(await this.redis.setIfAbsent(
        enfriamiento,
        ControlDeProcesos.ENFRIAMIENTO_SEG,
      ))
    ) {
      throw this.enfriando(titulo);
    }
    const runId = randomUUID();
    const traceId = ContextoDeTraza.actual()?.traceId ?? runId;
    try {
      await this.registrarPedido(
        runId,
        proceso,
        distributorId,
        actorUserId,
        motivo,
      );
    } catch (error) {
      await this.redis.del(enfriamiento);
      throw error;
    }
    conCorridaManual({ runId, requestedBy: actorUserId, distributorId }, () => {
      void correr().catch((error) =>
        this.logger.error(
          `La corrida manual de ${proceso} falló: ${errorMessage(error)}`,
        ),
      );
    });
    await this.esperarApertura(runId);
    return { runId, traceId };
  }

  /** Cierra el cortacircuito de una empresa: la próxima corrida la vuelve a intentar. */
  async cerrarCircuito(
    proceso: ProcessName,
    distributorId: string,
    ahora: Date = new Date(),
  ): Promise<void> {
    const clave = EmpresasParaProceso.claveDelCircuito(proceso, distributorId);
    const crudo = await this.redis.get(clave);
    let hasta = 0;
    try {
      hasta = crudo
        ? Number((JSON.parse(crudo) as { hasta?: number }).hasta)
        : 0;
    } catch {
      hasta = 0;
    }
    if (!(hasta > ahora.getTime())) {
      throw conCodigo(
        NotFoundException,
        404,
        'Esa empresa no tiene el proceso en pausa automática',
        CODIGOS_DE_CONTROL.CIRCUIT_NOT_OPEN,
      );
    }
    await this.redis.del(clave);
    await this.estadoPorEmpresa.cerrarCircuito(proceso, distributorId);
  }

  /**
   * El pedido de una corrida manual en la auditoría de datos, como las pausas
   * (que entran por trigger): actor, proceso, empresa y motivo, con el id de
   * la corrida. Va sin empresa en la cabecera: el motivo es interno de la
   * plataforma (D-O11) y la empresa no lo ve en su auditoría.
   */
  private async registrarPedido(
    runId: string,
    proceso: ProcessName,
    distributorId: string | null,
    actorUserId: string,
    motivo: string | null,
  ): Promise<void> {
    await AuditoriaDeDatos.registrar(this.dataSource.manager, {
      actionTypeId: AuditActionTypeId.CREATE,
      entity: 'ProcessRun',
      recordId: runId,
      distributorId: null,
      details: [
        { field: 'process', oldValue: null, newValue: proceso },
        { field: 'distributorId', oldValue: null, newValue: distributorId },
        { field: 'requestedBy', oldValue: null, newValue: actorUserId },
        { field: 'reason', oldValue: null, newValue: motivo },
      ],
    });
  }

  private enfriando(titulo: string): HttpException {
    return conCodigo(
      DemasiadasCorridas,
      429,
      `«${titulo}» se pidió hace menos de un minuto: esperá antes de volver a correrlo`,
      CODIGOS_DE_CONTROL.PROCESS_RUN_COOLDOWN,
    );
  }

  /** 404 `COMPANY_NOT_FOUND` si la empresa no existe o está dada de baja. */
  private async empresa(distributorId: string): Promise<void> {
    try {
      await this.distribuidoras.findOne(distributorId);
    } catch (error) {
      if (!(error instanceof NotFoundException)) throw error;
      throw conCodigo(
        NotFoundException,
        404,
        'La empresa no existe o está dada de baja',
        CODIGOS_DE_CONTROL.COMPANY_NOT_FOUND,
      );
    }
  }

  /**
   * La corrida se abre apenas arranca el método del proceso: se espera un
   * momento para que quien recibe el 202 ya la encuentre. Si no aparece (no se
   * pudo registrar), se responde igual.
   */
  private async esperarApertura(runId: string): Promise<void> {
    const limite = Date.now() + ControlDeProcesos.ESPERA_APERTURA_MS;
    while (Date.now() < limite) {
      if (await this.corridas.existe(runId)) return;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}

function aDto(f: FilaDeControl): ProcessControlResponseDto {
  return {
    process: f.process,
    distributorId: f.distributor_id,
    paused: true,
    reason: f.reason,
    publicMessage: f.public_message,
    until: f.paused_until ? new Date(f.paused_until) : null,
    updatedBy: f.updated_by,
    updatedAt: new Date(f.updated_at),
  };
}
