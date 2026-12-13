import {
  clasificarPorOmision,
  esPlazoVencido,
  estadoHttpDe,
  textoDeError,
} from './clasificacion';

describe('estadoHttpDe', () => {
  it.each([
    [{ status: 502 }, 502],
    [{ statusCode: 429 }, 429],
    [{ response: { status: 401 } }, 401],
    [{ $metadata: { httpStatusCode: 403 } }, 403],
    [{ cause: { status: 503 } }, 503],
  ])('%j → %i', (error, estado) => {
    expect(estadoHttpDe(error)).toBe(estado);
  });

  it.each([
    [{ status: 'x' }],
    [{ status: 99 }],
    [{ status: 600 }],
    [{ status: 4.5 }],
    [null],
    ['texto'],
  ])('%j no trae estado', (error) => {
    expect(estadoHttpDe(error)).toBeNull();
  });
});

describe('esPlazoVencido', () => {
  it('reconoce el nombre, el código y la causa', () => {
    expect(esPlazoVencido({ name: 'TimeoutError' })).toBe(true);
    expect(esPlazoVencido({ name: 'AbortError' })).toBe(true);
    expect(esPlazoVencido({ code: 'ETIMEDOUT' })).toBe(true);
    expect(esPlazoVencido({ code: 'UND_ERR_CONNECT_TIMEOUT' })).toBe(true);
    expect(esPlazoVencido({ cause: { code: 'ECONNABORTED' } })).toBe(true);
  });
  it('no confunde una falla común ni se cuelga con una causa que se apunta a sí misma', () => {
    expect(esPlazoVencido(new Error('boom'))).toBe(false);
    expect(esPlazoVencido({ code: 'ECONNREFUSED' })).toBe(false);
    const ciclo: Record<string, unknown> = {};
    ciclo.cause = ciclo;
    expect(esPlazoVencido(ciclo)).toBe(false);
  });
});

describe('clasificarPorOmision', () => {
  it('plazo → timeout; 401 y 403 → rejected; el resto → error', () => {
    expect(clasificarPorOmision({ name: 'TimeoutError' })).toBe('timeout');
    expect(clasificarPorOmision({ status: 401 })).toBe('rejected');
    expect(clasificarPorOmision({ status: 403 })).toBe('rejected');
    expect(clasificarPorOmision({ status: 400 })).toBe('error');
    expect(clasificarPorOmision({ status: 404 })).toBe('error');
    expect(clasificarPorOmision({ status: 500 })).toBe('error');
    expect(clasificarPorOmision(new Error('x'))).toBe('error');
  });
  it('un plazo vencido con un 401 es un plazo', () => {
    expect(clasificarPorOmision({ name: 'TimeoutError', status: 401 })).toBe(
      'timeout',
    );
  });
});

describe('textoDeError', () => {
  it('arma el texto de un Error, de un texto y de cualquier otra cosa', () => {
    expect(textoDeError(new TypeError('mal'))).toBe('TypeError: mal');
    expect(textoDeError(new Error(''))).toBe('Error');
    expect(textoDeError('hola')).toBe('hola');
    expect(textoDeError({ a: 1 })).toBe('{"a":1}');
    expect(textoDeError(undefined)).toBe('undefined');
    const circular: Record<string, unknown> = {};
    circular.yo = circular;
    expect(textoDeError(circular)).toBe('[object Object]');
  });
});
