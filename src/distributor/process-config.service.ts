import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { ModuleConfigService } from './module-config.service';
import { AccesoDeLaEmpresa } from '../platform/access/acceso-de-la-empresa.service';
import { moduloDeshabilitado } from '../platform/access/errores';
import {
  ESQUEMAS,
  PROCESOS_AUTOMATICOS,
  PROCESOS_DEL_NUCLEO,
  CampoDeProceso,
  ProcesoAutomatico,
  ValoresDeProceso,
  esProcesoAutomatico,
  sonLosDeOmision,
  validarParametros,
  valoresDesde,
} from './process-config';
import {
  ajustesDe,
  esCampoDeLaPlataforma,
} from './technical-settings/technical-settings';
import { TechnicalSettingsService } from './technical-settings/technical-settings.service';
import { CODIGOS_DE_ERROR, conCodigo } from '../common/errors/con-codigo';

/** Lo que devuelve la API: el esquema del proceso, sus valores vigentes y quién los modificó. */
export interface ProcesoVigente {
  process: ProcesoAutomatico;
  title: string;
  description: string;
  fields: CampoDeProceso[];
  params: ValoresDeProceso;
  isDefault: boolean;
  updatedAt: Date | null;
  updatedByUserId: string | null;
}

/**
 * Parámetros de los procesos automáticos configurables por distribuidora
 * (CU-172): valida contra el esquema de cada proceso y guarda con
 * `ModuleConfigService`. Una sola operación atiende a los cinco: lo que cambia
 * entre ellos es el esquema, no el flujo. Los procesos que consumen estos
 * parámetros los leen con `obtener`.
 */
@Injectable()
export class ProcessConfigService {
  constructor(
    private readonly configs: ModuleConfigService,
    private readonly acceso: AccesoDeLaEmpresa,
    private readonly tecnicos: TechnicalSettingsService,
  ) {}

  /** El proceso del path, o 404 si no es uno de los cinco configurables. */
  procesoConfigurable(proceso: string): ProcesoAutomatico {
    if (!esProcesoAutomatico(proceso)) {
      throw new NotFoundException(
        `El proceso "${proceso}" no es un proceso automático configurable`,
      );
    }
    return proceso;
  }

  /**
   * El proceso del path para la pantalla de la empresa: 404 si no es uno de
   * los configurables y 403 `MODULE_DISABLED` si es de un módulo que la
   * plataforma no le habilitó (los seis procesos son módulos con su mismo
   * nombre). La empresa no ve ni toca el interruptor de lo que no tiene.
   */
  async procesoHabilitado(
    proceso: string,
    distributorId: string,
  ): Promise<ProcesoAutomatico> {
    const configurable = this.procesoConfigurable(proceso);
    if (PROCESOS_DEL_NUCLEO.includes(configurable)) return configurable;
    if (
      !(await this.acceso.habilitado(
        distributorId,
        configurable as Exclude<ProcesoAutomatico, 'cash_alerts'>,
      ))
    ) {
      throw moduloDeshabilitado();
    }
    return configurable;
  }

  /**
   * Los valores que rigen para la distribuidora: los suyos (o los de omisión) y
   * los técnicos que fijó la plataforma. Al proceso le llegan juntos.
   */
  async obtener(
    distributorId: string,
    proceso: ProcesoAutomatico,
  ): Promise<ValoresDeProceso> {
    const [params, tecnicos] = await Promise.all([
      this.configs.parametros(distributorId, proceso),
      this.valoresTecnicos(distributorId, proceso),
    ]);
    return valoresDesde(ESQUEMAS[proceso], { ...params, ...tecnicos });
  }

  /** El proceso con todos sus campos (contrato de v1). */
  async vigentes(
    distributorId: string,
    proceso: ProcesoAutomatico,
  ): Promise<ProcesoVigente> {
    const esquema = ESQUEMAS[proceso];
    const [fila, tecnicos] = await Promise.all([
      this.configs.fila(distributorId, proceso),
      this.valoresTecnicos(distributorId, proceso),
    ]);
    const params = valoresDesde(esquema, { ...fila?.params, ...tecnicos });
    return {
      process: proceso,
      title: esquema.title,
      description: esquema.description,
      fields: esquema.fields,
      params,
      isDefault: sonLosDeOmision(esquema, params),
      updatedAt: fila?.updatedAt ?? null,
      updatedByUserId: fila?.updatedByUserId ?? null,
    };
  }

  /** El proceso como lo configura la empresa: sin los campos de la plataforma. */
  async vigentesDeLaEmpresa(
    distributorId: string,
    proceso: ProcesoAutomatico,
  ): Promise<ProcesoVigente> {
    const completo = await this.vigentes(distributorId, proceso);
    const fields = completo.fields.filter(
      (c) => !esCampoDeLaPlataforma(proceso, c.key),
    );
    return {
      ...completo,
      fields,
      params: Object.fromEntries(
        fields.map((c) => [c.key, completo.params[c.key]]),
      ),
      isDefault: fields.every((c) => completo.params[c.key] === c.default),
    };
  }

  /** Los procesos configurables con todos sus campos (contrato de v1). */
  todos(distributorId: string): Promise<ProcesoVigente[]> {
    return Promise.all(
      PROCESOS_AUTOMATICOS.map((p) => this.vigentes(distributorId, p)),
    );
  }

  todosDeLaEmpresa(distributorId: string): Promise<ProcesoVigente[]> {
    return Promise.all(
      PROCESOS_AUTOMATICOS.map((p) =>
        this.vigentesDeLaEmpresa(distributorId, p),
      ),
    );
  }

  /**
   * Reemplaza los parámetros del proceso: sólo se guarda lo que viene, lo demás
   * se lee con su valor por omisión (un cuerpo vacío restablece todo). Los
   * campos de la plataforma no se guardan acá: la v1 los acepta si vienen con
   * el valor que ya rige, porque un cliente viejo reenvía el cuerpo completo.
   */
  async guardar(
    distributorId: string,
    proceso: ProcesoAutomatico,
    cuerpo: unknown,
    actorUserId: string,
  ): Promise<ProcesoVigente> {
    const recibido = this.validado(proceso, cuerpo);
    const tecnicos = await this.valoresTecnicos(distributorId, proceso);
    if (
      Object.entries(recibido).some(
        ([campo, valor]) =>
          esCampoDeLaPlataforma(proceso, campo) && valor !== tecnicos[campo],
      )
    ) {
      throw campoDeLaPlataforma();
    }
    await this.guardarLoPropio(distributorId, proceso, recibido, actorUserId);
    return this.vigentes(distributorId, proceso);
  }

  /** Como `guardar`, sin aceptar ningún campo de la plataforma. */
  async guardarDeLaEmpresa(
    distributorId: string,
    proceso: ProcesoAutomatico,
    cuerpo: unknown,
    actorUserId: string,
  ): Promise<ProcesoVigente> {
    const recibido = this.validado(proceso, cuerpo);
    if (
      Object.keys(recibido).some((campo) =>
        esCampoDeLaPlataforma(proceso, campo),
      )
    ) {
      throw campoDeLaPlataforma();
    }
    await this.guardarLoPropio(distributorId, proceso, recibido, actorUserId);
    return this.vigentesDeLaEmpresa(distributorId, proceso);
  }

  /**
   * Los parámetros de una plantilla del alta guiada: los de negocio quedan en
   * la empresa y los técnicos, si no son los que ya rigen, como excepción suya.
   */
  async sembrar(
    manager: EntityManager,
    distributorId: string,
    proceso: ProcesoAutomatico,
    parametros: Record<string, number>,
    actorUserId: string,
  ): Promise<void> {
    const tecnicos = await this.valoresTecnicos(distributorId, proceso);
    await this.guardarLoPropio(
      distributorId,
      proceso,
      parametros,
      actorUserId,
      manager,
    );
    await this.tecnicos.fijar(
      ajustesDe(proceso).flatMap((a) =>
        parametros[a.field] === undefined ||
        parametros[a.field] === tecnicos[a.field]
          ? []
          : [
              {
                key: a.key,
                distributorId,
                value: parametros[a.field],
                reason: 'Plantilla del alta guiada',
                actorUserId,
              },
            ],
      ),
      manager,
    );
  }

  private validado(
    proceso: ProcesoAutomatico,
    cuerpo: unknown,
  ): Record<string, number> {
    const errores = validarParametros(ESQUEMAS[proceso], cuerpo);
    if (errores.length > 0) throw new BadRequestException(errores);
    return cuerpo as Record<string, number>;
  }

  private guardarLoPropio(
    distributorId: string,
    proceso: ProcesoAutomatico,
    recibido: Record<string, number>,
    actorUserId: string,
    manager?: EntityManager,
  ): Promise<void> {
    return this.configs.guardar(
      distributorId,
      proceso,
      Object.fromEntries(
        Object.entries(recibido).filter(
          ([campo]) => !esCampoDeLaPlataforma(proceso, campo),
        ),
      ),
      actorUserId,
      manager,
    );
  }

  private async valoresTecnicos(
    distributorId: string,
    proceso: ProcesoAutomatico,
  ): Promise<Record<string, number>> {
    if (ajustesDe(proceso).length === 0) return {};
    return (await this.tecnicos.vigentes(distributorId, proceso)).valores;
  }
}

function campoDeLaPlataforma(): BadRequestException {
  return conCodigo(
    BadRequestException,
    400,
    'Los parámetros técnicos del proceso los fija la plataforma',
    CODIGOS_DE_ERROR.PROCESS_PARAMS_PLATFORM_OWNED,
  );
}
