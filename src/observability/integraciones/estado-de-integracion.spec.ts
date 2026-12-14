import {
  estadoDeLaIntegracion,
  p95Aproximado,
  tasaDeError,
  type MedicionDeIntegracion,
} from './estado-de-integracion';
import { UMBRAL_P95_MS } from './integraciones';

const sana: MedicionDeIntegracion = {
  configurada: true,
  llamadas: 100,
  fallas: 0,
  llamadasTotales: 100,
  fallbacks: 0,
  p95Ms: 200,
  ultimoSondeoFallo: null,
};

const con = (
  cambios: Partial<MedicionDeIntegracion>,
): MedicionDeIntegracion => ({
  ...sana,
  ...cambios,
});

describe('estadoDeLaIntegracion (§7.3)', () => {
  it('sin configuración es not_configured, aunque tenga llamadas viejas o un sondeo fallido', () => {
    expect(
      estadoDeLaIntegracion(
        'osrm',
        con({ configurada: false, fallas: 100, ultimoSondeoFallo: true }),
      ),
    ).toBe('not_configured');
  });

  it('sin llamadas ni sondeo es unknown', () => {
    expect(
      estadoDeLaIntegracion(
        's3',
        con({ llamadas: 0, llamadasTotales: 0, p95Ms: null }),
      ),
    ).toBe('unknown');
  });

  it('un sondeo sin llamadas de negocio ya no es unknown', () => {
    expect(
      estadoDeLaIntegracion(
        's3',
        con({
          llamadas: 0,
          llamadasTotales: 0,
          p95Ms: null,
          ultimoSondeoFallo: false,
        }),
      ),
    ).toBe('ok');
  });

  it('el último sondeo fallido es down, con pocas llamadas y sin errores en el tráfico', () => {
    expect(
      estadoDeLaIntegracion('resend', con({ ultimoSondeoFallo: true })),
    ).toBe('down');
  });

  it('50 % de error con 5 llamadas es down; con 4 llamadas o 49 % no', () => {
    expect(
      estadoDeLaIntegracion('mercadopago', con({ llamadas: 10, fallas: 5 })),
    ).toBe('down');
    expect(
      estadoDeLaIntegracion('mercadopago', con({ llamadas: 5, fallas: 3 })),
    ).toBe('down');
    expect(
      estadoDeLaIntegracion('mercadopago', con({ llamadas: 4, fallas: 4 })),
    ).toBe('degraded');
    expect(
      estadoDeLaIntegracion('mercadopago', con({ llamadas: 100, fallas: 49 })),
    ).toBe('degraded');
  });

  it('10 % de error es degraded; 9 % es ok', () => {
    expect(
      estadoDeLaIntegracion('fcm', con({ llamadas: 100, fallas: 10 })),
    ).toBe('degraded');
    expect(
      estadoDeLaIntegracion('fcm', con({ llamadas: 100, fallas: 9 })),
    ).toBe('ok');
  });

  it('cualquier fallback es degraded (OSRM → línea recta)', () => {
    expect(estadoDeLaIntegracion('osrm', con({ fallbacks: 1 }))).toBe(
      'degraded',
    );
  });

  it('un p95 sobre el umbral de la integración es degraded; en el umbral, ok', () => {
    const umbral = UMBRAL_P95_MS.redis;
    expect(estadoDeLaIntegracion('redis', con({ p95Ms: umbral + 1 }))).toBe(
      'degraded',
    );
    expect(estadoDeLaIntegracion('redis', con({ p95Ms: umbral }))).toBe('ok');
    // El mismo p95 que degrada a Redis es normal para el lector.
    expect(
      estadoDeLaIntegracion('document_reader', con({ p95Ms: 20_000 })),
    ).toBe('ok');
  });

  it('un sondeo que salió bien después de una falla vieja no baja el estado', () => {
    expect(
      estadoDeLaIntegracion('postgres', con({ ultimoSondeoFallo: false })),
    ).toBe('ok');
  });

  it('sana es ok', () => {
    expect(estadoDeLaIntegracion('s3', sana)).toBe('ok');
  });
});

describe('tasaDeError', () => {
  it('es fallas sobre llamadas, y 0 sin llamadas', () => {
    expect(tasaDeError(10, 3)).toBeCloseTo(0.3);
    expect(tasaDeError(0, 0)).toBe(0);
  });
});

describe('p95Aproximado', () => {
  it('sin llamadas es null', () => {
    expect(p95Aproximado([0, 0, 0, 0, 0], 0)).toBeNull();
  });

  it('es el tope del primer balde que junta el 95 %', () => {
    expect(p95Aproximado([95, 5, 0, 0, 0], 250)).toBe(100);
    expect(p95Aproximado([94, 6, 0, 0, 0], 250)).toBe(300);
    expect(p95Aproximado([0, 0, 10, 0, 0], 900)).toBe(1000);
  });

  it('en el último balde devuelve el máximo observado', () => {
    expect(p95Aproximado([10, 0, 0, 0, 90], 12_345)).toBe(12_345);
  });
});
