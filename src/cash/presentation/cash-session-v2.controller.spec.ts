import { PATH_METADATA, VERSION_METADATA } from '@nestjs/common/constants';
import { V1_Y_V3 } from '../../common/constants/versiones';
import { CashSessionController } from './cash-session.controller';
import { CashSessionV2Controller } from './cash-session-v2.controller';

describe('sesiones de caja en la API v2', () => {
  it('la vista previa vive en `/cash-sessions` versiones 2 y 3, y el resto de las sesiones en la v1 y la v3', () => {
    expect(
      Reflect.getMetadata(VERSION_METADATA, CashSessionV2Controller),
    ).toEqual(['2', '3']);
    expect(Reflect.getMetadata(PATH_METADATA, CashSessionV2Controller)).toBe(
      'cash-sessions',
    );
    expect(
      Reflect.getMetadata(VERSION_METADATA, CashSessionController),
    ).toEqual(V1_Y_V3);
  });

  it('delega en el servicio con la distribuidora', async () => {
    const vistaPreviaDelCierre = jest.fn().mockResolvedValue({ difference: 1 });
    const c = new CashSessionV2Controller({
      vistaPreviaDelCierre,
    } as never);
    await c.vistaPrevia('s1', { countedAmount: 10 }, 'd1');
    expect(vistaPreviaDelCierre).toHaveBeenCalledWith(
      's1',
      { countedAmount: 10 },
      'd1',
    );
  });
});
