import {
  avisoDeEmpresaSinAdministrador,
  avisoDeLaPruebaPorVencer,
  avisoDeLaPruebaVencida,
  diasParaElFin,
  umbralDeAviso,
  vencioYSeAviso,
} from './avisos-de-empresas';

const EMPRESA = { id: 'e1', nombre: 'Gas del Sur' };
// 12:00 en Argentina.
const AHORA = new Date('2026-12-12T15:00:00Z');
const enDias = (dias: number, hora = 'T18:00:00Z') =>
  new Date(`2026-12-${String(12 + dias).padStart(2, '0')}${hora}`);

describe('días hasta el fin de la prueba (calendario argentino)', () => {
  it('cuenta días de calendario, no períodos de 24 horas', () => {
    // 23:30 en Argentina de hoy y 00:30 de mañana: están a un día de distancia.
    const hoyTarde = new Date('2026-12-13T02:30:00Z');
    const mananaTemprano = new Date('2026-12-13T03:30:00Z');
    expect(diasParaElFin(hoyTarde, mananaTemprano)).toBe(1);
    expect(diasParaElFin(AHORA, enDias(7))).toBe(7);
    expect(diasParaElFin(AHORA, enDias(0))).toBe(0);
    expect(diasParaElFin(AHORA, new Date('2026-12-11T20:00:00Z'))).toBe(-1);
  });

  it('un fin a las 22:00 argentinas (01:00 UTC del día siguiente) cuenta como ese día', () => {
    expect(diasParaElFin(AHORA, new Date('2026-12-20T01:00:00Z'))).toBe(7);
  });
});

describe('umbral del aviso', () => {
  it.each([
    [8, null],
    [7, 7],
    [6, 7],
    [4, 7],
    [3, 3],
    [2, 3],
    [1, 1],
    [0, null],
    [-1, null],
  ])('con %i días faltantes el umbral es %s', (dias, esperado) => {
    expect(umbralDeAviso(dias)).toBe(esperado);
  });

  it('si el proceso no corrió y quedan 2 días, avisa el de 3 y no el de 7', () => {
    expect(umbralDeAviso(2)).toBe(3);
  });
});

describe('prueba vencida', () => {
  it('no venció mientras el fin sea futuro, aunque sea hoy', () => {
    expect(vencioYSeAviso(AHORA, enDias(0, 'T20:00:00Z'))).toBe(false);
  });

  it('venció cuando el fin ya pasó, hasta 7 días después', () => {
    expect(vencioYSeAviso(AHORA, new Date('2026-12-12T14:00:00Z'))).toBe(true);
    expect(vencioYSeAviso(AHORA, new Date('2026-12-05T14:00:00Z'))).toBe(true);
  });

  it('una prueba vencida hace más de una semana ya no es un aviso nuevo', () => {
    expect(vencioYSeAviso(AHORA, new Date('2026-12-04T14:00:00Z'))).toBe(false);
  });
});

describe('textos y claves de los avisos', () => {
  const fin = new Date('2026-12-19T18:00:00Z');

  it('por vencer: el título dice cuándo y la clave lleva empresa, día de fin y umbral', () => {
    const siete = avisoDeLaPruebaPorVencer(EMPRESA, fin, 7);
    expect(siete).toMatchObject({
      kind: 'company_trial_ending',
      title: 'La prueba de Gas del Sur vence en 7 días',
      dedupeKey: 'company-trial-ending:e1:2026-12-19:7',
    });
    expect(siete.body).toContain('19/12/2026');
    expect(avisoDeLaPruebaPorVencer(EMPRESA, fin, 1).title).toBe(
      'La prueba de Gas del Sur vence mañana',
    );
  });

  it('si se extiende la prueba, la clave cambia y vuelve a avisar', () => {
    const extendida = new Date('2026-12-26T18:00:00Z');
    expect(avisoDeLaPruebaPorVencer(EMPRESA, fin, 7).dedupeKey).not.toBe(
      avisoDeLaPruebaPorVencer(EMPRESA, extendida, 7).dedupeKey,
    );
  });

  it('vencida: una clave por empresa y fecha de fin', () => {
    expect(avisoDeLaPruebaVencida(EMPRESA, fin)).toMatchObject({
      kind: 'company_trial_ended',
      dedupeKey: 'company-trial-ended:e1:2026-12-19',
    });
  });

  it('sin administrador: una clave por semana (lunes argentino) y empresa', () => {
    // 12/12/2026 es sábado: la semana empezó el lunes 7.
    const lunes = avisoDeEmpresaSinAdministrador(EMPRESA, AHORA);
    expect(lunes).toMatchObject({
      kind: 'company_without_admin',
      dedupeKey: 'company-without-admin:e1:2026-12-07',
    });
    const mismaSemana = avisoDeEmpresaSinAdministrador(
      EMPRESA,
      new Date('2026-12-13T20:00:00Z'),
    );
    expect(mismaSemana.dedupeKey).toBe(lunes.dedupeKey);
    const siguiente = avisoDeEmpresaSinAdministrador(
      EMPRESA,
      new Date('2026-12-14T15:00:00Z'),
    );
    expect(siguiente.dedupeKey).toBe('company-without-admin:e1:2026-12-14');
  });
});
