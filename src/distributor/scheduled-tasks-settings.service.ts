import { BadRequestException, Injectable } from '@nestjs/common';
import { CODIGOS_DE_ERROR, conCodigo } from '../common/errors/con-codigo';
import { RedisService } from '../redis/redis.service';
import { ModuleConfigService } from './module-config.service';
import { ConfigurableProcess } from './entities/module-config.entity';
import { claveDeAjuste } from './technical-settings/technical-settings';
import { TechnicalSettingsService } from './technical-settings/technical-settings.service';
import {
  ScheduledTasksSettings,
  TareaConIntervalo,
  TIC_SEGUNDOS,
  scheduledTasksDesde,
  scheduledTasksPorDefecto,
  sonLosDeOmision,
} from './scheduled-tasks-settings';

/** Las frecuencias (de máquina) que también configura la plataforma en v2. */
export const TAREAS_CON_INTERVALO = Object.keys(
  TIC_SEGUNDOS,
) as TareaConIntervalo[];

/** Lo que devuelve la API: la frecuencia vigente y quién la modificó. */
export interface ScheduledTasksVigentes extends ScheduledTasksSettings {
  isDefault: boolean;
  updatedAt: Date | null;
  updatedByUserId: string | null;
}

interface EntradaDeCache {
  settings: ScheduledTasksSettings;
  /** Generación de la configuración con que se cargó (ver `claveDeGeneracion`). */
  generacion: string;
  venceEn: number;
}

/**
 * Frecuencia de las tareas programadas por distribuidora (CU-173). Las cuatro
 * frecuencias son ajustes técnicos de la plataforma (`TechnicalSettingsService`:
 * un valor general y excepciones por empresa); la hora del aviso de flota es de
 * la empresa y se guarda en `module_config` (proceso `scheduled_tasks`).
 *
 * El `@Cron` no admite una expresión distinta por distribuidora: cada tarea
 * conserva su tic fijo y, al empezar cada tic, pide con `distribuidorasQueCorren`
 * el conjunto de distribuidoras a las que les toca. La marca de última
 * ejecución vive en Redis (una por distribuidora y tarea) y vence sola al
 * cumplirse el intervalo; con varias instancias, el SET NX decide una sola.
 *
 * La clave de la marca incluye el intervalo: al cambiarlo se consulta otra
 * clave y la marca del intervalo anterior no frena al nuevo. Y cada lectura
 * compara las generaciones de Redis (la de los ajustes técnicos y la de la
 * distribuidora) con las de la copia en memoria: si difieren, la descarta y
 * relee la configuración.
 */
@Injectable()
export class ScheduledTasksSettingsService {
  static readonly CACHE_TTL_MS = 60_000;

  private readonly cache = new Map<string, EntradaDeCache>();

  constructor(
    private readonly configs: ModuleConfigService,
    private readonly redis: RedisService,
    private readonly tecnicos: TechnicalSettingsService,
  ) {}

  /** Los parámetros que rigen (con copia en memoria de un minuto, validada por generación). */
  async obtener(
    distributorId: string | null | undefined,
  ): Promise<ScheduledTasksSettings> {
    if (!distributorId) return scheduledTasksPorDefecto();
    return (await this.cargar(distributorId)).settings;
  }

  /** Lo configurado en la base, sin la copia en memoria (lo que muestra el panel). */
  async vigentes(distributorId: string): Promise<ScheduledTasksVigentes> {
    const [fila, tecnicos] = await Promise.all([
      this.configs.fila(distributorId, ConfigurableProcess.SCHEDULED_TASKS),
      this.tecnicos.vigentes(
        distributorId,
        ConfigurableProcess.SCHEDULED_TASKS,
      ),
    ]);
    const settings = scheduledTasksDesde({
      ...fila?.params,
      ...tecnicos.valores,
    });
    const mandaElTecnico =
      tecnicos.updatedAt !== null &&
      (!fila || tecnicos.updatedAt > fila.updatedAt);
    const ultimo = mandaElTecnico ? tecnicos : fila;
    return {
      ...settings,
      isDefault: sonLosDeOmision(settings),
      updatedAt: ultimo?.updatedAt ?? null,
      updatedByUserId: ultimo?.updatedByUserId ?? null,
    };
  }

  /**
   * Lo que cambia la plataforma en una empresa: las frecuencias que llegan
   * quedan como excepción de esa empresa. Una que ya rige no se vuelve a
   * escribir, así la empresa sigue el valor general.
   */
  async guardarDeLaPlataforma(
    distributorId: string,
    settings: Partial<Record<TareaConIntervalo, number>>,
    actorUserId: string,
  ): Promise<ScheduledTasksVigentes> {
    const vigentes = await this.vigentes(distributorId);
    await this.tecnicos.fijar(
      TAREAS_CON_INTERVALO.flatMap((tarea) => {
        const value = settings[tarea];
        if (value == null || value === vigentes[tarea]) return [];
        return [
          {
            key: claveDeAjuste(ConfigurableProcess.SCHEDULED_TASKS, tarea),
            distributorId,
            value,
            reason: 'Cambio desde las tareas programadas de la empresa',
            actorUserId,
          },
        ];
      }),
    );
    return this.vigentes(distributorId);
  }

  /**
   * La ruta v1 todavía recibe el cuerpo histórico completo. Las frecuencias
   * que reenvía un cliente viejo se aceptan sólo si ya son las vigentes; la
   * empresa conserva la facultad de cambiar su hora de aviso.
   */
  async guardarDeLaEmpresaV1(
    distributorId: string,
    settings: Partial<ScheduledTasksSettings>,
    actorUserId: string,
  ): Promise<ScheduledTasksVigentes> {
    const vigentes = await this.vigentes(distributorId);
    for (const tarea of TAREAS_CON_INTERVALO) {
      if (settings[tarea] != null && settings[tarea] !== vigentes[tarea]) {
        throw conCodigo(
          BadRequestException,
          400,
          'Las frecuencias de las tareas programadas las fija la plataforma',
          CODIGOS_DE_ERROR.SCHEDULED_TASKS_PLATFORM_OWNED,
        );
      }
    }
    return this.guardarHoraDeLaEmpresa(distributorId, settings, actorUserId);
  }

  /** La hora del aviso de flota, lo único que fija la empresa. */
  async guardarHoraDeLaEmpresa(
    distributorId: string,
    settings: Pick<Partial<ScheduledTasksSettings>, 'fleetAlertHour'>,
    actorUserId: string,
  ): Promise<ScheduledTasksVigentes> {
    if (settings.fleetAlertHour != null) {
      await this.configs.guardar(
        distributorId,
        ConfigurableProcess.SCHEDULED_TASKS,
        { fleetAlertHour: settings.fleetAlertHour },
        actorUserId,
      );
      await this.redis.incr(this.claveDeGeneracion(distributorId));
      this.cache.delete(distributorId);
    }
    return this.vigentes(distributorId);
  }

  /**
   * Al empezar un tic: de las distribuidoras con trabajo (`ids`), las que
   * corren ahora. Deja la marca de cada una en este momento, en una sola
   * pasada, antes de procesar nada. Con el intervalo igual al tic corre siempre
   * y no hay marca.
   *
   * La marca vence medio tic antes del intervalo, no justo en él: el reloj del
   * cron tiene jitter y, si la marca durara el intervalo exacto, un tic que
   * llega unos milisegundos antes la encontraría viva y la distribuidora
   * correría un tic tarde.
   */
  async distribuidorasQueCorren(
    tarea: TareaConIntervalo,
    ids: readonly string[],
  ): Promise<Set<string>> {
    const corren = new Set<string>();
    for (const id of new Set(ids)) {
      if (await this.leTocaCorrer(tarea, id)) corren.add(id);
    }
    return corren;
  }

  /**
   * Devuelve el intervalo entero a una distribuidora cuyo tic falló antes de
   * procesarla: borra su marca para que no pierda un intervalo completo.
   */
  async liberarMarca(
    tarea: TareaConIntervalo,
    distributorId: string,
  ): Promise<void> {
    const { settings } = await this.cargar(distributorId);
    await this.redis.del(
      this.claveDeMarca(tarea, distributorId, settings[tarea]),
    );
  }

  /** ¿Es la hora del aviso de flota de esta distribuidora? (el tic es de una hora). */
  async esLaHoraDelAvisoDeFlota(
    distributorId: string,
    horaActual: number,
  ): Promise<boolean> {
    return (await this.obtener(distributorId)).fleetAlertHour === horaActual;
  }

  private async leTocaCorrer(
    tarea: TareaConIntervalo,
    distributorId: string,
  ): Promise<boolean> {
    const { settings } = await this.cargar(distributorId);
    const intervalo = settings[tarea];
    const tic = TIC_SEGUNDOS[tarea];
    if (intervalo <= tic) return true;
    return this.redis.setIfAbsentMs(
      this.claveDeMarca(tarea, distributorId, intervalo),
      intervalo * 1000 - (tic * 1000) / 2,
    );
  }

  private async cargar(distributorId: string): Promise<EntradaDeCache> {
    // La generación se lee ANTES que la configuración: si un cambio cae en el
    // medio, lo cargado queda con la generación vieja y se relee en la próxima.
    const generacion = await this.generacionVigente(distributorId);
    const guardada = this.cache.get(distributorId);
    if (
      guardada &&
      guardada.generacion === generacion &&
      guardada.venceEn > Date.now()
    ) {
      return { ...guardada, settings: { ...guardada.settings } };
    }
    const [params, tecnicos] = await Promise.all([
      this.configs.parametros(
        distributorId,
        ConfigurableProcess.SCHEDULED_TASKS,
      ),
      this.tecnicos.vigentes(
        distributorId,
        ConfigurableProcess.SCHEDULED_TASKS,
      ),
    ]);
    const entrada = {
      settings: scheduledTasksDesde({ ...params, ...tecnicos.valores }),
      generacion,
      venceEn: Date.now() + ScheduledTasksSettingsService.CACHE_TTL_MS,
    };
    this.cache.set(distributorId, entrada);
    return { ...entrada, settings: { ...entrada.settings } };
  }

  private async generacionVigente(distributorId: string): Promise<string> {
    const [general, propia] = await Promise.all([
      this.tecnicos.generacion(),
      this.redis.get(this.claveDeGeneracion(distributorId)),
    ]);
    return `${general}:${propia ?? '0'}`;
  }

  private claveDeGeneracion(distributorId: string) {
    return `scheduled-task:gen:${distributorId}`;
  }

  private claveDeMarca(
    tarea: TareaConIntervalo,
    distributorId: string,
    intervaloSegundos: number,
  ) {
    return `scheduled-task:${tarea}:${distributorId}:${intervaloSegundos}`;
  }
}
