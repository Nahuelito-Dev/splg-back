import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, IsNull, Repository } from 'typeorm';
import { CODIGOS_DE_ERROR, conCodigo } from '../../common/errors/con-codigo';
import { errorMessage } from '../../common/errors/error-message';
import { RedisService } from '../../redis/redis.service';
import { PlatformTechnicalSetting } from './platform-technical-setting.entity';
import {
  AJUSTES_TECNICOS,
  ajustesDe,
  mensajeDeAjusteInvalido,
  valorDeAjusteValido,
  type AjusteTecnico,
} from './technical-settings';

/** Los ajustes de un proceso que rigen para una empresa. */
export interface AjustesVigentes {
  /** Campo → valor (excepción, si no general, si no de fábrica). */
  valores: Record<string, number>;
  /** El último cambio que la alcanza, o `null` si rige todo de fábrica. */
  updatedAt: Date | null;
  updatedByUserId: string | null;
}

export interface CambioDeAjuste {
  key: string;
  /** `null`: el valor general. */
  distributorId: string | null;
  /** `null`: quita el ajuste y vuelve a regir el nivel de abajo. */
  value: number | null;
  reason: string;
  actorUserId: string | null;
}

/** La generación de los ajustes: sube con cada cambio e invalida las copias en memoria. */
export const CLAVE_DE_GENERACION_DE_AJUSTES = 'technical-settings:gen';

/** Lectura y escritura de los ajustes técnicos de la plataforma. */
@Injectable()
export class TechnicalSettingsService {
  private readonly logger = new Logger(TechnicalSettingsService.name);

  constructor(
    @InjectRepository(PlatformTechnicalSetting)
    private readonly settings: Repository<PlatformTechnicalSetting>,
    private readonly redis: RedisService,
  ) {}

  /** El ajuste de la clave, o 404 si no existe. */
  ajuste(key: string): AjusteTecnico {
    const ajuste = AJUSTES_TECNICOS.find((a) => a.key === key);
    if (!ajuste) {
      throw conCodigo(
        NotFoundException,
        404,
        'Ese ajuste técnico no existe',
        CODIGOS_DE_ERROR.TECHNICAL_SETTING_UNKNOWN,
      );
    }
    return ajuste;
  }

  /** Los ajustes del proceso que rigen para la empresa. */
  async vigentes(
    distributorId: string,
    proceso: string,
  ): Promise<AjustesVigentes> {
    const ajustes = ajustesDe(proceso);
    if (ajustes.length === 0) {
      return { valores: {}, updatedAt: null, updatedByUserId: null };
    }
    const settingKey = In(ajustes.map((a) => a.key));
    const filas = await this.settings.find({
      where: [
        { settingKey, distributorId: IsNull() },
        { settingKey, distributorId },
      ],
    });
    const valores: Record<string, number> = {};
    for (const a of ajustes) {
      const propias = filas.filter(
        (f) => f.settingKey === a.key && valorDeAjusteValido(a, f.value),
      );
      const rige =
        propias.find((f) => f.distributorId !== null) ?? propias.at(0);
      valores[a.field] = rige?.value ?? a.default;
    }
    const ultima = filas.reduce<PlatformTechnicalSetting | null>(
      (u, f) => (u && u.updatedAt >= f.updatedAt ? u : f),
      null,
    );
    return {
      valores,
      updatedAt: ultima?.updatedAt ?? null,
      updatedByUserId: ultima?.updatedByUserId ?? null,
    };
  }

  /** Todo lo fijado, con el nombre de la empresa y de quién lo cambió. */
  fijados(key?: string): Promise<PlatformTechnicalSetting[]> {
    return this.settings
      .createQueryBuilder('s')
      .leftJoin('s.distributor', 'd')
      .leftJoin('s.updatedBy', 'u')
      .select(['s', 'd.distributorId', 'd.name', 'u.userId', 'u.fullName'])
      .where('(s.distributor_id IS NULL OR d."deletedAt" IS NULL)')
      .andWhere(key ? 's.setting_key = :key' : '1 = 1', { key })
      .orderBy('d.name', 'ASC')
      .getMany();
  }

  /**
   * Fija o quita ajustes, todos o ninguno. Con `manager`, en la transacción de
   * quien llama, que después avisa con `avisarCambio`.
   */
  async fijar(
    cambios: readonly CambioDeAjuste[],
    manager?: EntityManager,
  ): Promise<void> {
    if (cambios.length === 0) return;
    for (const c of cambios) {
      const ajuste = this.ajuste(c.key);
      if (c.value !== null && !valorDeAjusteValido(ajuste, c.value)) {
        throw new BadRequestException([mensajeDeAjusteInvalido(ajuste)]);
      }
    }
    if (manager) return this.escribir(cambios, manager);
    await this.settings.manager.transaction((m) => this.escribir(cambios, m));
    await this.avisarCambio();
  }

  /**
   * Sube la generación para que las copias en memoria se relean. Si Redis no
   * responde, el cambio ya quedó guardado y rige al vencer esas copias.
   */
  async avisarCambio(): Promise<void> {
    try {
      await this.redis.incr(CLAVE_DE_GENERACION_DE_AJUSTES);
    } catch (error) {
      this.logger.warn(
        `Los ajustes técnicos se guardaron pero no se pudo avisar el cambio: ${errorMessage(error)}`,
      );
    }
  }

  async generacion(): Promise<string> {
    return (await this.redis.get(CLAVE_DE_GENERACION_DE_AJUSTES)) ?? '0';
  }

  private async escribir(
    cambios: readonly CambioDeAjuste[],
    manager: EntityManager,
  ): Promise<void> {
    // Siempre en el mismo orden: dos cambios simultáneos no se traban entre sí.
    const ordenados = [...cambios].sort((a, b) => a.key.localeCompare(b.key));
    for (const c of ordenados) {
      const destino =
        c.distributorId === null
          ? `("setting_key") WHERE "distributor_id" IS NULL`
          : `("distributor_id", "setting_key") WHERE "distributor_id" IS NOT NULL`;
      await manager.query(
        `INSERT INTO "platform_technical_setting"
           ("setting_key", "distributor_id", "value", "reason", "updated_by_user_id")
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT ${destino}
         DO UPDATE SET "value" = EXCLUDED."value", "reason" = EXCLUDED."reason",
                       "updated_by_user_id" = EXCLUDED."updated_by_user_id",
                       "updated_at" = now()`,
        [c.key, c.distributorId, c.value, c.reason, c.actorUserId],
      );
    }
  }
}
