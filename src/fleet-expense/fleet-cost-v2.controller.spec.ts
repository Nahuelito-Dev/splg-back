import { PATH_METADATA, VERSION_METADATA } from '@nestjs/common/constants';
import { SOLO_V1 } from '../common/constants/versiones';
import { CarFleetController } from './car-fleet.controller';
import { FleetCostV2Controller } from './fleet-cost-v2.controller';

describe('tablero de costos de la flota en la API v2', () => {
  it('vive en `/fleet/costs` versiones 2 y 3, y el tablero de la v1 no pasa de la v1', () => {
    expect(
      Reflect.getMetadata(VERSION_METADATA, FleetCostV2Controller),
    ).toEqual(['2', '3']);
    expect(Reflect.getMetadata(PATH_METADATA, FleetCostV2Controller)).toBe(
      'fleet/costs',
    );
    const tableroV1 = Object.getOwnPropertyNames(CarFleetController.prototype)
      .map(
        (nombre) =>
          Object.getOwnPropertyDescriptor(CarFleetController.prototype, nombre)
            ?.value as object,
      )
      .find((h) => Reflect.getMetadata(PATH_METADATA, h) === 'fleet/costs');
    expect(Reflect.getMetadata(VERSION_METADATA, tableroV1 as object)).toEqual(
      SOLO_V1,
    );
  });
});
