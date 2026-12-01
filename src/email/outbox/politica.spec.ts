import {
  MotivoDeDescarte,
  TipoDeErrorDelCorreo as K,
} from './domain/email-outbox';
import {
  decidirTrasFallo,
  ESPERA_BASE_MS,
  ESPERA_MAXIMA_MS,
  ESPERA_POR_LIMITE_MS,
  esperaDeReintento,
  JITTER,
} from './politica';

const SIN_JITTER = () => 0.5;
const AHORA = new Date('2026-11-28T12:00:00Z');

function fallo(kind: K, intentos: number, extra: object = {}) {
  return {
    kind,
    intentos,
    maxIntentos: 8,
    expiraEn: null,
    ahora: AHORA,
    ...extra,
  };
}

describe('esperaDeReintento', () => {
  it('duplica desde 30 s y topa en 1 h', () => {
    const esperas = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) =>
      esperaDeReintento(n, SIN_JITTER),
    );
    expect(esperas).toEqual([
      30_000,
      60_000,
      120_000,
      240_000,
      480_000,
      960_000,
      1_920_000,
      ESPERA_MAXIMA_MS,
      ESPERA_MAXIMA_MS,
    ]);
  });

  it('el jitter queda dentro de ±20 %', () => {
    const base = ESPERA_BASE_MS;
    expect(esperaDeReintento(1, () => 0)).toBe(base * (1 - JITTER));
    expect(esperaDeReintento(1, () => 1)).toBe(base * (1 + JITTER));
  });

  it('un intento menor que 1 cuenta como el primero', () => {
    expect(esperaDeReintento(0, SIN_JITTER)).toBe(ESPERA_BASE_MS);
  });
});

describe('decidirTrasFallo', () => {
  it.each([K.INVALID_RECIPIENT, K.REJECTED, K.RENDER])(
    '%s es permanente: falla en el primer intento',
    (kind) => {
      expect(decidirTrasFallo(fallo(kind, 1), SIN_JITTER)).toEqual({
        accion: 'fallar',
      });
    },
  );

  it.each([K.PROVIDER_DOWN, K.TIMEOUT, K.UNKNOWN])(
    '%s reintenta con espera creciente',
    (kind) => {
      expect(decidirTrasFallo(fallo(kind, 2), SIN_JITTER)).toEqual({
        accion: 'reintentar',
        esperaMs: 60_000,
        cuenta: true,
      });
    },
  );

  it('al llegar al tope de intentos falla; un intento antes todavía reintenta', () => {
    expect(decidirTrasFallo(fallo(K.PROVIDER_DOWN, 7), SIN_JITTER).accion).toBe(
      'reintentar',
    );
    expect(decidirTrasFallo(fallo(K.PROVIDER_DOWN, 8), SIN_JITTER)).toEqual({
      accion: 'fallar',
    });
  });

  it('el límite del proveedor espera poco y no gasta intentos, aunque vaya por el último', () => {
    expect(decidirTrasFallo(fallo(K.RATE_LIMITED, 8), SIN_JITTER)).toEqual({
      accion: 'reintentar',
      esperaMs: ESPERA_POR_LIMITE_MS,
      cuenta: false,
    });
  });

  it('la falta de configuración reintenta sin tope de intentos, hasta que vence', () => {
    expect(decidirTrasFallo(fallo(K.CONFIG, 20), SIN_JITTER).accion).toBe(
      'reintentar',
    );
    const vence = new Date(AHORA.getTime() + 60_000);
    expect(
      decidirTrasFallo(fallo(K.CONFIG, 20, { expiraEn: vence }), SIN_JITTER),
    ).toEqual({ accion: 'descartar', motivo: MotivoDeDescarte.EXPIRED });
  });

  it('si el próximo intento caería después de la vigencia, se descarta como vencido', () => {
    const vence = new Date(AHORA.getTime() + 30_000);
    expect(
      decidirTrasFallo(
        fallo(K.PROVIDER_DOWN, 1, { expiraEn: vence }),
        SIN_JITTER,
      ),
    ).toEqual({ accion: 'descartar', motivo: MotivoDeDescarte.EXPIRED });
    const venceDespues = new Date(AHORA.getTime() + 31_000);
    expect(
      decidirTrasFallo(
        fallo(K.PROVIDER_DOWN, 1, { expiraEn: venceDespues }),
        SIN_JITTER,
      ).accion,
    ).toBe('reintentar');
  });
});
