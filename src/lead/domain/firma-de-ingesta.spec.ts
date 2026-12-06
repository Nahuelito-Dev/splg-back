import {
  firmarIngesta,
  ResultadoDeFirma,
  VENTANA_DE_FIRMA_MS,
  verificarFirmaDeIngesta,
} from './firma-de-ingesta';

const SECRETO = 'secreto-de-prueba-de-16-o-mas';
const AHORA = new Date('2026-12-05T15:00:00.000Z');
const SEGUNDOS = String(Math.floor(AHORA.getTime() / 1000));
const IP = '203.0.113.9';
const CUERPO = Buffer.from(
  JSON.stringify({ contactName: 'Laura', email: 'l@a.com' }),
);

function verificar(
  cambios: Partial<Parameters<typeof verificarFirmaDeIngesta>[0]> = {},
) {
  return verificarFirmaDeIngesta({
    secreto: SECRETO,
    cuerpo: CUERPO,
    firma: `sha256=${firmarIngesta(SECRETO, SEGUNDOS, IP, CUERPO)}`,
    marcaDeTiempo: SEGUNDOS,
    ipDelVisitante: IP,
    ahora: AHORA,
    ...cambios,
  });
}

describe('firma del alta pública de leads', () => {
  it('una firma correcta y reciente es válida', () => {
    expect(verificar()).toBe(ResultadoDeFirma.VALIDA);
  });

  it('no acepta la marca de tiempo en milisegundos', () => {
    const ms = String(AHORA.getTime());
    expect(
      verificar({
        marcaDeTiempo: ms,
        firma: `sha256=${firmarIngesta(SECRETO, ms, IP, CUERPO)}`,
      }),
    ).toBe(ResultadoDeFirma.MALFORMADA);
  });

  it('la IP del visitante va firmada: cambiarla o sacarla invalida la firma', () => {
    expect(verificar({ ipDelVisitante: '198.51.100.7' })).toBe(
      ResultadoDeFirma.NO_COINCIDE,
    );
    expect(verificar({ ipDelVisitante: '' })).toBe(
      ResultadoDeFirma.NO_COINCIDE,
    );
  });

  it('sin la cabecera de IP se firma con la IP vacía', () => {
    expect(
      verificar({
        ipDelVisitante: '',
        firma: `sha256=${firmarIngesta(SECRETO, SEGUNDOS, '', CUERPO)}`,
      }),
    ).toBe(ResultadoDeFirma.VALIDA);
  });

  it('firmada con otro secreto no coincide', () => {
    expect(
      verificar({
        firma: `sha256=${firmarIngesta('otro-secreto-distinto-123', SEGUNDOS, IP, CUERPO)}`,
      }),
    ).toBe(ResultadoDeFirma.NO_COINCIDE);
  });

  it('con el cuerpo alterado no coincide', () => {
    expect(verificar({ cuerpo: Buffer.from('{"contactName":"Otra"}') })).toBe(
      ResultadoDeFirma.NO_COINCIDE,
    );
  });

  it('la marca de tiempo va firmada: cambiarla invalida la firma', () => {
    const otra = String(Number(SEGUNDOS) + 10);
    expect(verificar({ marcaDeTiempo: otra })).toBe(
      ResultadoDeFirma.NO_COINCIDE,
    );
  });

  it.each([
    ['hace 6 minutos', -(VENTANA_DE_FIRMA_MS + 60_000)],
    ['dentro de 6 minutos', VENTANA_DE_FIRMA_MS + 60_000],
  ])('%s está fuera de la ventana', (_, delta) => {
    const marca = String(Math.floor((AHORA.getTime() + delta) / 1000));
    expect(
      verificar({
        marcaDeTiempo: marca,
        firma: `sha256=${firmarIngesta(SECRETO, marca, IP, CUERPO)}`,
      }),
    ).toBe(ResultadoDeFirma.FUERA_DE_VENTANA);
  });

  it('hace 4 minutos todavía vale', () => {
    const marca = String(Math.floor((AHORA.getTime() - 4 * 60_000) / 1000));
    expect(
      verificar({
        marcaDeTiempo: marca,
        firma: `sha256=${firmarIngesta(SECRETO, marca, IP, CUERPO)}`,
      }),
    ).toBe(ResultadoDeFirma.VALIDA);
  });

  it.each([
    ['sin firma', { firma: undefined }],
    ['sin marca de tiempo', { marcaDeTiempo: undefined }],
    [
      'sin el prefijo sha256=',
      { firma: firmarIngesta(SECRETO, SEGUNDOS, IP, CUERPO) },
    ],
    ['con un hex corto', { firma: 'sha256=abcd' }],
    ['con caracteres que no son hex', { firma: `sha256=${'z'.repeat(64)}` }],
    ['con una marca que no es un número', { marcaDeTiempo: 'ayer' }],
  ])('%s está malformada', (_, cambios) => {
    expect(verificar(cambios)).toBe(ResultadoDeFirma.MALFORMADA);
  });
});
