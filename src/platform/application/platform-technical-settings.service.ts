import { Injectable } from '@nestjs/common';
import { DistributorService } from '../../distributor/distributor.service';
import type { PlatformTechnicalSetting } from '../../distributor/technical-settings/platform-technical-setting.entity';
import {
  AJUSTES_TECNICOS,
  type AjusteTecnico,
} from '../../distributor/technical-settings/technical-settings';
import { TechnicalSettingsService } from '../../distributor/technical-settings/technical-settings.service';
import type {
  SetTechnicalSettingDto,
  TechnicalSettingChangeDto,
  TechnicalSettingDto,
  TechnicalSettingsResponseDto,
} from '../presentation/dto/technical-settings.dto';

/** Los ajustes técnicos, como los ve y los cambia la plataforma. */
@Injectable()
export class PlatformTechnicalSettingsService {
  constructor(
    private readonly distributors: DistributorService,
    private readonly settings: TechnicalSettingsService,
  ) {}

  async listar(): Promise<TechnicalSettingsResponseDto> {
    const filas = await this.settings.fijados();
    return { items: AJUSTES_TECNICOS.map((a) => aDto(a, filas)) };
  }

  /** Cambia el valor general: alcanza a toda empresa sin excepción propia. */
  fijarGeneral(
    key: string,
    dto: SetTechnicalSettingDto,
    actorUserId: string,
  ): Promise<TechnicalSettingDto> {
    return this.fijar(key, null, dto, actorUserId);
  }

  /** Cambia el valor de una empresa; a las demás no las toca. */
  async fijarDeLaEmpresa(
    key: string,
    distributorId: string,
    dto: SetTechnicalSettingDto,
    actorUserId: string,
  ): Promise<TechnicalSettingDto> {
    this.settings.ajuste(key);
    await this.distributors.findOne(distributorId);
    return this.fijar(key, distributorId, dto, actorUserId);
  }

  private async fijar(
    key: string,
    distributorId: string | null,
    { value, reason }: SetTechnicalSettingDto,
    actorUserId: string,
  ): Promise<TechnicalSettingDto> {
    const ajuste = this.settings.ajuste(key);
    await this.settings.fijar([
      { key, distributorId, value, reason, actorUserId },
    ]);
    return aDto(ajuste, await this.settings.fijados(key));
  }
}

function aDto(
  a: AjusteTecnico,
  filas: readonly PlatformTechnicalSetting[],
): TechnicalSettingDto {
  const propias = filas.filter((f) => f.settingKey === a.key);
  const general = propias.find((f) => f.distributorId === null);
  return {
    key: a.key,
    process: a.process,
    processTitle: a.processTitle,
    label: a.label,
    unit: a.unit,
    min: a.min,
    max: a.max,
    step: a.step,
    defaultValue: a.default,
    globalValue: general?.value ?? null,
    globalChange: general ? cambio(general) : null,
    exceptions: propias.flatMap((f) =>
      f.distributorId === null || f.value === null
        ? []
        : [
            {
              distributorId: f.distributorId,
              distributorName: f.distributor?.name ?? '',
              value: f.value,
              ...cambio(f),
            },
          ],
    ),
  };
}

const cambio = (f: PlatformTechnicalSetting): TechnicalSettingChangeDto => ({
  reason: f.reason,
  updatedAt: f.updatedAt,
  updatedByName: f.updatedBy?.fullName ?? null,
});
