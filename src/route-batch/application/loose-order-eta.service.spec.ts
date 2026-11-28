import { DataSource } from 'typeorm';
import { ProcessConfigService } from '../../distributor/process-config.service';
import {
  EstimacionDelPedido,
  RegistroDeEstimadores,
} from '../../gateways/estimacion-del-pedido-suelto';
import { RedisService } from '../../redis/redis.service';
import { haversineMatrix } from '../../routes/route-matrix';
import { instanteDelDia } from '../domain/route-sheet-rules';
import { LooseOrderEtaService } from './loose-order-eta.service';
import { RouteSheetCalculator } from './route-sheet-calculator.service';
import { RouteSheetDataService } from './route-sheet-data.service';
import { RouteSheetWriter } from './route-sheet-writer.service';
import { DIA, DIST, PARAMS, calculadora, pedido } from './route-sheet.fixtures';

const AHORA = instanteDelDia(DIA, '10:00');
const CHOFER = { lat: -27.37, lng: -55.9 };
const CONFIG = { etaRecalcMinSeconds: 120, etaRecalcMinMeters: 300 };

function armar(
  o: {
    enHoja?: boolean;
    pedidoSuelto?: ReturnType<typeof pedido> | null;
    redis?: Record<string, string>;
    redisCaido?: boolean;
    matrizDemorada?: boolean;
  } = {},
) {
  const kv: Record<string, string> = { ...(o.redis ?? {}) };
  const redis = {
    get: jest.fn((k: string) =>
      o.redisCaido
        ? Promise.reject(new Error('redis'))
        : Promise.resolve(kv[k] ?? null),
    ),
    setex: jest.fn((k: string, _t: number, v: string) => {
      if (o.redisCaido) return Promise.reject(new Error('redis'));
      kv[k] = v;
      return Promise.resolve();
    }),
  };
  const ds = {
    query: jest.fn().mockResolvedValue(o.enHoja ? [{ '?column?': 1 }] : []),
  };
  const data = {
    pedidos: jest
      .fn()
      .mockResolvedValue(
        o.pedidoSuelto === null ? [] : [o.pedidoSuelto ?? pedido('o1')],
      ),
  };
  const writer = {
    parametros: jest.fn().mockResolvedValue(PARAMS),
  };
  const processConfig = { obtener: jest.fn().mockResolvedValue(CONFIG) };
  const registro = new RegistroDeEstimadores();
  let destrabarMatriz = () => undefined as void;
  const compuerta = new Promise<void>((r) => {
    destrabarMatriz = r;
  });
  const real = calculadora();
  const matriz = jest.fn((...a: Parameters<typeof real.escenario>) =>
    o.matrizDemorada
      ? compuerta.then(() => real.escenario(...a))
      : real.escenario(...a),
  );
  const svc = new LooseOrderEtaService(
    ds as unknown as DataSource,
    data as unknown as RouteSheetDataService,
    { escenario: matriz } as unknown as RouteSheetCalculator,
    writer as unknown as RouteSheetWriter,
    processConfig as unknown as ProcessConfigService,
    redis as unknown as RedisService,
    registro,
  );
  return {
    svc,
    ds,
    data,
    redis,
    registro,
    kv,
    matriz,
    processConfig,
    writer,
    destrabarMatriz: () => destrabarMatriz(),
  };
}

const entrada = (pos = CHOFER) => ({
  orderId: 'o1',
  distributorId: DIST,
  ...pos,
});

/** Pide la estimación y espera (sólo el test) a que termine el recálculo en segundo plano. */
async function pedir(
  svc: LooseOrderEtaService,
  pos: { lat: number; lng: number },
  nowMs: number,
) {
  const alActualizar = jest.fn<void, [EstimacionDelPedido]>();
  const inmediata = await svc.estimar(entrada(pos), alActualizar, nowMs);
  await Promise.all([
    ...(
      svc as unknown as { enVuelo: Map<string, Promise<void>> }
    ).enVuelo.values(),
  ]);
  return { inmediata, alActualizar };
}

describe('LooseOrderEtaService (pedido suelto de M1)', () => {
  it('la primera vez no hay estimación previa: responde null ya y avisa la nueva al terminar, con la cuenta de la hoja', async () => {
    const { svc } = armar();
    const p = pedido('o1');
    const m = haversineMatrix([
      CHOFER,
      { lat: p.lat as number, lng: p.lng as number },
    ]);

    const { inmediata, alActualizar } = await pedir(svc, CHOFER, AHORA);

    expect(inmediata).toBeNull();
    expect(alActualizar).toHaveBeenCalledTimes(1);
    const r = alActualizar.mock.calls[0][0];
    expect(r.remainingKm).toBeCloseTo(m.km[0][1], 2);
    expect(r.remainingKm).toBeGreaterThan(0);
    const esperado = Math.max(
      Math.round(AHORA + m.minutes[0][1] * 60_000),
      p.slotStartMs as number,
    );
    expect(new Date(r.etaAt).getTime()).toBe(esperado);
  });

  it('no espera al cálculo: con la matriz demorada responde ya y el aviso llega cuando termina', async () => {
    const { svc, destrabarMatriz } = armar({ matrizDemorada: true });
    const alActualizar = jest.fn<void, [EstimacionDelPedido]>();

    const inmediata = await svc.estimar(entrada(), alActualizar, AHORA);

    expect(inmediata).toBeNull();
    expect(alActualizar).not.toHaveBeenCalled();
    await new Promise((r) => setImmediate(r));
    destrabarMatriz();
    await Promise.all([
      ...(
        svc as unknown as { enVuelo: Map<string, Promise<void>> }
      ).enVuelo.values(),
    ]);
    expect(alActualizar).toHaveBeenCalledTimes(1);
  });

  it('con un recálculo en vuelo, otro GPS no lo duplica y recibe la estimación guardada', async () => {
    const { svc, destrabarMatriz, matriz } = armar({ matrizDemorada: true });
    await svc.estimar(entrada(), jest.fn(), AHORA);
    await svc.estimar(entrada(), jest.fn(), AHORA + 20_000);
    await svc.estimar(entrada(), jest.fn(), AHORA + 40_000);
    expect(matriz).toHaveBeenCalledTimes(1);
    await new Promise((r) => setImmediate(r));
    destrabarMatriz();
    await Promise.all([
      ...(
        svc as unknown as { enVuelo: Map<string, Promise<void>> }
      ).enVuelo.values(),
    ]);
  });

  it('un pedido sin franja se estima desde ahora (no espera a ninguna apertura)', async () => {
    const { svc } = armar({
      pedidoSuelto: pedido('o1', { slotStartMs: null, slotEndMs: null }),
    });
    const { alActualizar } = await pedir(svc, CHOFER, AHORA);
    const eta = new Date(alActualizar.mock.calls[0][0].etaAt).getTime();
    expect(eta).toBeGreaterThan(AHORA);
    expect(eta - AHORA).toBeLessThan(30 * 60_000);
  });

  it('con franja que todavía no abrió, la hora es la de apertura (como en la hoja)', async () => {
    const { svc } = armar({
      pedidoSuelto: pedido('o1', {
        slotStartMs: instanteDelDia(DIA, '15:00'),
        slotEndMs: instanteDelDia(DIA, '18:00'),
      }),
    });
    const { alActualizar } = await pedir(svc, CHOFER, AHORA);
    expect(new Date(alActualizar.mock.calls[0][0].etaAt).getTime()).toBe(
      instanteDelDia(DIA, '15:00'),
    );
  });

  it('un pedido que va en una hoja no se estima: ni se calcula ni se devuelve lo cacheado', async () => {
    const { svc, data } = armar({ enHoja: true });
    const { inmediata, alActualizar } = await pedir(svc, CHOFER, AHORA);
    expect(inmediata).toBeNull();
    expect(alActualizar).not.toHaveBeenCalled();
    expect(data.pedidos).not.toHaveBeenCalled();
  });

  it('si el pedido entra a una hoja con una estimación ya cacheada, deja de devolverla (pasado el recuerdo de 15 s)', async () => {
    const { svc, ds } = armar();
    const primera = await pedir(svc, CHOFER, AHORA);
    const segunda = await pedir(svc, CHOFER, AHORA + 30_000);
    expect(primera.inmediata).toBeNull();
    expect(segunda.inmediata).not.toBeNull();
    // La hoja se confirma con el pedido adentro.
    ds.query.mockResolvedValue([{ '?column?': 1 }]);
    const tercera = await pedir(svc, CHOFER, AHORA + 60_000);
    expect(tercera.inmediata).toBeNull();
  });

  it('un pedido inexistente, de otra distribuidora o sin punto no se estima', async () => {
    const a = await pedir(armar({ pedidoSuelto: null }).svc, CHOFER, AHORA);
    expect(a.alActualizar).not.toHaveBeenCalled();
    const b = await pedir(
      armar({ pedidoSuelto: pedido('o1', { lat: null, lng: null }) }).svc,
      CHOFER,
      AHORA,
    );
    expect(b.alActualizar).not.toHaveBeenCalled();
  });

  it('pide el pedido de ESA distribuidora', async () => {
    const { svc, data } = armar();
    await pedir(svc, CHOFER, AHORA);
    expect(data.pedidos).toHaveBeenCalledWith(DIST, ['o1']);
  });

  it('con el chofer quieto y poco tiempo, devuelve lo guardado sin recalcular', async () => {
    const { svc, data } = armar();
    const primera = await pedir(svc, CHOFER, AHORA);
    const segunda = await pedir(svc, CHOFER, AHORA + 30_000);
    expect(segunda.inmediata).toEqual(primera.alActualizar.mock.calls[0][0]);
    expect(data.pedidos).toHaveBeenCalledTimes(1);
  });

  it('pasado el mínimo de tiempo (o de metros) recalcula', async () => {
    const { svc, data } = armar();
    await pedir(svc, CHOFER, AHORA);
    await pedir(svc, CHOFER, AHORA + 121_000);
    expect(data.pedidos).toHaveBeenCalledTimes(2);
    await pedir(
      svc,
      { lat: CHOFER.lat + 0.005, lng: CHOFER.lng },
      AHORA + 141_000,
    );
    expect(data.pedidos).toHaveBeenCalledTimes(3);
  });

  it('los parámetros de la distribuidora no se leen de la base en cada GPS', async () => {
    const { svc, processConfig, writer } = armar();
    for (let i = 0; i < 5; i++) {
      await pedir(svc, CHOFER, AHORA + i * 10_000);
    }
    expect(processConfig.obtener).toHaveBeenCalledTimes(1);
    expect(writer.parametros).toHaveBeenCalledTimes(1);
    // Vencido el TTL se vuelven a leer.
    await pedir(svc, CHOFER, AHORA + 5 * 60_000);
    expect(processConfig.obtener).toHaveBeenCalledTimes(2);
  });

  it('con Redis caído devuelve null y estima igual en segundo plano', async () => {
    const { svc } = armar({ redisCaido: true });
    const { inmediata, alActualizar } = await pedir(svc, CHOFER, AHORA);
    expect(inmediata).toBeNull();
    expect(alActualizar).toHaveBeenCalledTimes(1);
  });

  it('al iniciar se registra como el estimador del gateway', async () => {
    const { svc, registro } = armar();
    svc.onModuleInit();
    const r = await registro.estimar(entrada(), jest.fn());
    expect(r).toBeNull();
    await Promise.all([
      ...(
        svc as unknown as { enVuelo: Map<string, Promise<void>> }
      ).enVuelo.values(),
    ]);
  });
});
