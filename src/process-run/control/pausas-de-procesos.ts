import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { errorMessage } from '../../common/errors/error-message';
import { ProcessName } from '../domain/process-catalog';
import { ProcessControl } from './entities/process-control.entity';

/** Una pausa que rige ahora. */
export interface PausaVigente {
  controlId: string;
  process: ProcessName;
  /** `null`: el proceso entero. */
  distributorId: string | null;
  reason: string;
  publicMessage: string | null;
  until: Date | null;
  updatedBy: string;
  updatedAt: Date;
}

/**
 * Las pausas vigentes de los procesos (`process_control`), para quien corre:
 * el registrador (pausa del proceso entero) y `EmpresasParaProceso` (pausa de
 * una empresa). Se consulta en cada tic de cada proceso, así que se guarda en
 * memoria unos segundos; quien pausa o reanuda en esta instancia la invalida
 * en el acto, y otra instancia se entera en `VIGENCIA_MS` como mucho.
 *
 * Esa demora entre instancias se acepta sólo para decidir si arranca el
 * proceso entero y para el primer filtro de empresas: la pausa de UNA empresa
 * se vuelve a leer de la base, sin esta memoria, justo antes de ejecutarla y
 * con su cerrojo tomado (`empresaEnPausaEnLaBase`). Así una pausa puesta en
 * otra instancia, o a mitad de una corrida, rige para la empresa siguiente.
 *
 * El vencimiento (`paused_until`) se mira contra el reloj en cada lectura: una
 * pausa vencida deja de regir sola, aunque siga en la memoria.
 *
 * La lista de pausas vigentes, si la base no responde, sale vacía (sólo es el
 * primer filtro del arranque). La lectura que decide por empresa,
 * `empresaEnPausaEnLaBase`, en cambio falla cerrada.
 */
@Injectable()
export class PausasDeProcesos {
  static readonly VIGENCIA_MS = 5_000;

  private readonly logger = new Logger(PausasDeProcesos.name);
  private enMemoria: { hasta: number; pausas: PausaVigente[] } | null = null;

  constructor(
    @InjectRepository(ProcessControl)
    private readonly controles: Repository<ProcessControl>,
  ) {}

  /** Lo próximo que se pregunte va a la base. */
  invalidar(): void {
    this.enMemoria = null;
  }

  async vigentes(ahora: Date = new Date()): Promise<PausaVigente[]> {
    const todas = await this.leer(ahora.getTime());
    return todas.filter(
      (p) => p.until === null || p.until.getTime() > ahora.getTime(),
    );
  }

  /** La pausa del proceso entero, si rige. */
  async delProceso(
    proceso: ProcessName,
    ahora: Date = new Date(),
  ): Promise<PausaVigente | null> {
    return (
      (await this.vigentes(ahora)).find(
        (p) => p.process === proceso && p.distributorId === null,
      ) ?? null
    );
  }

  /** La pausa de una empresa en un proceso, si rige. */
  async deLaEmpresa(
    proceso: ProcessName,
    distributorId: string,
    ahora: Date = new Date(),
  ): Promise<PausaVigente | null> {
    return (
      (await this.vigentes(ahora)).find(
        (p) => p.process === proceso && p.distributorId === distributorId,
      ) ?? null
    );
  }

  /** Las empresas que tienen ese proceso en pausa. */
  async empresasEnPausa(
    proceso: ProcessName,
    ahora: Date = new Date(),
  ): Promise<ReadonlySet<string>> {
    const empresas = new Set<string>();
    for (const p of await this.vigentes(ahora)) {
      if (p.process === proceso && p.distributorId) {
        empresas.add(p.distributorId);
      }
    }
    return empresas;
  }

  /**
   * Si la empresa tiene el proceso en pausa (la suya o la del proceso entero), leído de la base en el momento
   * (sin la memoria de `VIGENCIA_MS`). Si la base no responde, se toma como
   * pausada: la pausa es un control de contención y no puede fallar abierta
   * (sin base, además, la empresa tampoco podría procesarse). Es la lectura que
   * decide por empresa: el filtro del arranque, con su memoria, sólo adelanta.
   */
  async empresaEnPausaEnLaBase(
    proceso: ProcessName,
    distributorId: string,
    ahora: Date = new Date(),
  ): Promise<boolean> {
    try {
      // La de la empresa y la del proceso entero: cualquiera de las dos vigente
      // frena a la empresa.
      const filas = await this.controles.find({
        where: [
          { paused: true, process: proceso, distributorId },
          { paused: true, process: proceso, distributorId: IsNull() },
        ],
      });
      return filas.some(
        (f) =>
          f.pausedUntil === null || f.pausedUntil.getTime() > ahora.getTime(),
      );
    } catch (error) {
      this.logger.warn(
        `No se pudo leer la pausa de ${proceso} para ${distributorId}; no se ejecuta: ${errorMessage(error)}`,
      );
      return true;
    }
  }

  private async leer(ahoraMs: number): Promise<PausaVigente[]> {
    if (this.enMemoria && this.enMemoria.hasta > ahoraMs) {
      return this.enMemoria.pausas;
    }
    try {
      const filas = await this.controles.find({ where: { paused: true } });
      const pausas = filas.map(
        (f): PausaVigente => ({
          controlId: f.controlId,
          process: f.process,
          distributorId: f.distributorId,
          reason: f.reason,
          publicMessage: f.publicMessage,
          until: f.pausedUntil,
          updatedBy: f.updatedBy,
          updatedAt: f.updatedAt,
        }),
      );
      this.enMemoria = {
        hasta: ahoraMs + PausasDeProcesos.VIGENCIA_MS,
        pausas,
      };
      return pausas;
    } catch (error) {
      this.logger.warn(
        `No se pudieron leer las pausas de los procesos: ${errorMessage(error)}`,
      );
      return [];
    }
  }
}
