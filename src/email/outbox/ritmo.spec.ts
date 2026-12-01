import { PLAZO_DEL_TURNO_MS, RitmoDeEnvio } from './ritmo';

describe('RitmoDeEnvio', () => {
  function armar(porSegundo: number) {
    let ahora = 10_000;
    const dormidas: number[] = [];
    const ritmo = new RitmoDeEnvio(
      porSegundo,
      () => ahora,
      (ms) => {
        dormidas.push(ms);
        ahora += ms;
        return Promise.resolve();
      },
    );
    return { ritmo, dormidas, avanzar: (ms: number) => (ahora += ms) };
  }

  it('el primer envío sale sin esperar y el siguiente espera el intervalo', async () => {
    const { ritmo, dormidas } = armar(2);
    await ritmo.esperarTurno();
    await ritmo.esperarTurno();
    await ritmo.esperarTurno();
    expect(dormidas).toEqual([500, 500]);
  });

  it('sólo espera lo que falta si ya pasó parte del intervalo', async () => {
    const { ritmo, dormidas, avanzar } = armar(2);
    await ritmo.esperarTurno();
    avanzar(200);
    await ritmo.esperarTurno();
    expect(dormidas).toEqual([300]);
  });

  it('10 envíos a 2 por segundo no superan el tope: 4,5 s entre el primero y el último', async () => {
    const { ritmo, dormidas } = armar(2);
    for (let i = 0; i < 10; i++) await ritmo.esperarTurno();
    expect(dormidas.reduce((a, b) => a + b, 0)).toBe(4500);
  });

  it('con ritmo 0 no espera', async () => {
    const { ritmo, dormidas } = armar(0);
    await ritmo.esperarTurno();
    await ritmo.esperarTurno();
    expect(dormidas).toEqual([]);
  });
});

describe('RitmoDeEnvio con turno compartido entre instancias', () => {
  /** Un «Redis» en memoria con un reloj común: SET NX PX. */
  function compartido() {
    let ahora = 0;
    const vence = new Map<string, number>();
    const reservar = (ms: number) => {
      if ((vence.get('turno') ?? 0) > ahora) return Promise.resolve(false);
      vence.set('turno', ahora + ms);
      return Promise.resolve(true);
    };
    const instancia = () =>
      new RitmoDeEnvio(
        2,
        () => ahora,
        (ms) => {
          ahora += ms;
          return Promise.resolve();
        },
        reservar,
      );
    return { instancia, ahora: () => ahora };
  }

  it('dos instancias a 2/s juntas no pasan de 2 por segundo', async () => {
    const { instancia, ahora } = compartido();
    const a = instancia();
    const b = instancia();
    const salidas: number[] = [];
    for (let i = 0; i < 6; i++) {
      await (i % 2 === 0 ? a : b).esperarTurno();
      salidas.push(ahora());
    }
    for (let i = 1; i < salidas.length; i++) {
      expect(salidas[i] - salidas[i - 1]).toBeGreaterThanOrEqual(500);
    }
  });

  it('si Redis no contesta, no frena la cola: pasado el plazo sigue con el ritmo local', async () => {
    jest.useFakeTimers();
    try {
      const ritmo = new RitmoDeEnvio(
        2,
        () => 0,
        () => Promise.resolve(),
        () => new Promise<boolean>(() => undefined),
      );
      let listo = false;
      const turno = ritmo.esperarTurno().then(() => {
        listo = true;
      });
      await jest.advanceTimersByTimeAsync(PLAZO_DEL_TURNO_MS - 1);
      expect(listo).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      await turno;
      expect(listo).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('si el turno compartido falla (Redis caído), sigue con el ritmo local', async () => {
    let ahora = 10_000;
    const ritmo = new RitmoDeEnvio(
      2,
      () => ahora,
      (ms) => {
        ahora += ms;
        return Promise.resolve();
      },
      () => Promise.reject(new Error('Redis caído')),
    );
    await ritmo.esperarTurno();
    await ritmo.esperarTurno();
    expect(ahora).toBe(10_500);
  });
});
