import { DriversGateway } from './drivers.gateway';
import {
  EstimacionDelPedido,
  RegistroDeEstimadores,
} from './estimacion-del-pedido-suelto';

const ETA = '2026-11-14T13:20:00.000Z';

function armar(
  o: {
    estimar?: jest.Mock;
    activo?: {
      orderId: string;
      customerId: string;
      distributorId?: string | null;
    } | null;
    sinRegistro?: boolean;
  } = {},
) {
  const redis = {
    updateDriverLocation: jest.fn().mockResolvedValue(undefined),
    getDriverLastLocation: jest
      .fn()
      .mockResolvedValue({ lat: -27.5, lng: -55.8, at: null }),
    getDriverActiveOrder: jest
      .fn()
      .mockResolvedValue(
        o.activo === undefined
          ? { orderId: 'o1', customerId: 'c1', distributorId: 'd1' }
          : o.activo,
      ),
  };
  const customers = {
    notifyCustomer: jest.fn<void, [string, string, Record<string, unknown>]>(),
  };
  const admin = { notifyAdmins: jest.fn() };
  const registro = new RegistroDeEstimadores();
  const estimar =
    o.estimar ?? jest.fn().mockResolvedValue({ etaAt: ETA, remainingKm: 3.4 });
  registro.registrar({ estimar });
  const g = new DriversGateway(
    redis as never,
    { obtener: jest.fn().mockResolvedValue({ userId: 'u-chofer' }) } as never,
    customers as never,
    admin as never,
    undefined,
    undefined,
    o.sinRegistro ? undefined : registro,
  );
  const mover = () =>
    g.handleDriverLocation({ lat: -27.4, lng: -55.9 }, {
      data: {},
      disconnect: jest.fn(),
    } as never);
  return { mover, customers, admin, estimar, redis };
}

describe('order:driver-location del pedido suelto (M1)', () => {
  it('lleva etaAt y remainingKm al cliente y al panel de la distribuidora', async () => {
    const { mover, customers, admin, estimar } = armar();
    await mover();
    expect(estimar).toHaveBeenCalledWith(
      { orderId: 'o1', distributorId: 'd1', lat: -27.4, lng: -55.9 },
      expect.any(Function),
    );
    const esperado = expect.objectContaining({
      orderId: 'o1',
      driverId: 'u-chofer',
      lat: -27.4,
      lng: -55.9,
      etaAt: ETA,
      remainingKm: 3.4,
    }) as unknown;
    expect(customers.notifyCustomer).toHaveBeenCalledWith(
      'c1',
      'order:driver-location',
      esperado,
    );
    expect(admin.notifyAdmins).toHaveBeenCalledWith(
      'order:driver-location',
      esperado,
      'd1',
    );
  });

  it('si no se puede estimar (pedido en una hoja), la posición viaja sin esos campos', async () => {
    const { mover, customers } = armar({
      estimar: jest.fn().mockResolvedValue(null),
    });
    await mover();
    const payload = customers.notifyCustomer.mock.calls[0][2];
    expect(payload).not.toHaveProperty('etaAt');
    expect(payload).not.toHaveProperty('remainingKm');
    expect(payload.orderId).toBe('o1');
  });

  it('si la estimación falla, el seguimiento sigue (sin los campos nuevos)', async () => {
    const { mover, customers, admin } = armar({
      estimar: jest.fn().mockRejectedValue(new Error('osrm')),
    });
    await expect(mover()).resolves.toBeUndefined();
    expect(customers.notifyCustomer).toHaveBeenCalledTimes(1);
    expect(admin.notifyAdmins).toHaveBeenCalledTimes(1);
    expect(customers.notifyCustomer.mock.calls[0][2]).not.toHaveProperty(
      'etaAt',
    );
  });

  it('sin distribuidora en el tracking o sin registro de estimadores, no estima', async () => {
    const a = armar({ activo: { orderId: 'o1', customerId: 'c1' } });
    await a.mover();
    expect(a.estimar).not.toHaveBeenCalled();
    expect(a.customers.notifyCustomer).toHaveBeenCalledTimes(1);

    const b = armar({ sinRegistro: true });
    await b.mover();
    expect(b.estimar).not.toHaveBeenCalled();
    expect(b.customers.notifyCustomer).toHaveBeenCalledTimes(1);
  });

  it('sin pedido en reparto no se emite ni se estima', async () => {
    const { mover, customers, estimar } = armar({ activo: null });
    await mover();
    expect(estimar).not.toHaveBeenCalled();
    expect(customers.notifyCustomer).not.toHaveBeenCalled();
  });
});

describe('order:driver-location sin esperar al recálculo', () => {
  it('la posición sale ya con la última estimación y, cuando termina el recálculo, se vuelve a emitir con la hora nueva y la posición más reciente', async () => {
    let terminar: (e: EstimacionDelPedido) => void = () => undefined;
    const estimar = jest.fn(
      (_entrada: unknown, alActualizar: (e: EstimacionDelPedido) => void) => {
        // La estimación guardada se devuelve ya; el recálculo (matriz lenta) termina después.
        terminar = alActualizar;
        return Promise.resolve({ etaAt: ETA, remainingKm: 3.4 });
      },
    );
    const { mover, customers, admin } = armar({ estimar });

    await mover();

    expect(customers.notifyCustomer).toHaveBeenCalledTimes(1);
    expect(admin.notifyAdmins).toHaveBeenCalledTimes(1);
    expect(customers.notifyCustomer.mock.calls[0][2]).toMatchObject({
      lat: -27.4,
      etaAt: ETA,
    });

    terminar({ etaAt: '2026-11-14T13:30:00.000Z', remainingKm: 2.9 });
    await new Promise((r) => setImmediate(r));

    expect(customers.notifyCustomer).toHaveBeenCalledTimes(2);
    expect(customers.notifyCustomer.mock.calls[1][2]).toMatchObject({
      lat: -27.5,
      lng: -55.8,
      etaAt: '2026-11-14T13:30:00.000Z',
      remainingKm: 2.9,
    });
    expect(admin.notifyAdmins).toHaveBeenCalledTimes(2);
  });

  it('un estimador que nunca termina no frena la posición (el handler no espera al cálculo)', async () => {
    const estimar = jest.fn(() => Promise.resolve(null));
    const { mover, customers } = armar({ estimar });
    await mover();
    expect(customers.notifyCustomer).toHaveBeenCalledTimes(1);
    expect(customers.notifyCustomer.mock.calls[0][2]).not.toHaveProperty(
      'etaAt',
    );
  });
});

describe('RegistroDeEstimadores', () => {
  it('sin estimador registrado no estima', async () => {
    expect(
      await new RegistroDeEstimadores().estimar(
        { orderId: 'o', distributorId: 'd', lat: 0, lng: 0 },
        jest.fn(),
      ),
    ).toBeNull();
  });
});
