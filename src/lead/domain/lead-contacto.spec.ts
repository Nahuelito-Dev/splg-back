import {
  claveDeRepetidos,
  normalizarCorreo,
  normalizarTelefono,
} from './lead-contacto';

describe('normalizarCorreo', () => {
  it('pasa a minúsculas y recorta', () => {
    expect(normalizarCorreo('  Laura@GasDelLitoral.COM ')).toBe(
      'laura@gasdellitoral.com',
    );
  });

  it.each([null, undefined, '', '   '])('%p queda sin dato', (valor) => {
    expect(normalizarCorreo(valor)).toBeNull();
  });
});

describe('normalizarTelefono', () => {
  it.each([
    ['341 555 1212', '+5493415551212'],
    ['3415551212', '+5493415551212'],
    ['(0341) 555-1212', '+5493415551212'],
    ['0341 15 555 1212', '+5493415551212'],
    ['341 15 5551212', '+5493415551212'],
    ['+54 9 341 555 1212', '+5493415551212'],
    ['+543415551212', '+5493415551212'],
    ['5493415551212', '+5493415551212'],
    ['0054 9 341 555 1212', '+5493415551212'],
    ['011 15 5555 1212', '+5491155551212'],
    ['11 5555 1212', '+5491155551212'],
    ['+54 9 11 5555-1212', '+5491155551212'],
    ['0376 15 456 7890', '+5493764567890'],
  ])('%s → %s', (entrada, esperado) => {
    expect(normalizarTelefono(entrada)).toBe(esperado);
  });

  it('un número de otro país queda en E.164 con su prefijo', () => {
    expect(normalizarTelefono('+598 99 123 456')).toBe('+59899123456');
    expect(normalizarTelefono('00598 99 123 456')).toBe('+59899123456');
  });

  it.each([
    null,
    undefined,
    '',
    '   ',
    'abc',
    '12345',
    '+54 9 341 555',
    '+0123456789012345678',
  ])('%p no es un teléfono', (valor) => {
    expect(normalizarTelefono(valor)).toBeNull();
  });
});

describe('claveDeRepetidos', () => {
  it('es el hash del correo cuando hay, aunque haya teléfono', () => {
    const conAmbos = claveDeRepetidos('a@b.com', '+5493415551212');
    expect(conAmbos).toBe(claveDeRepetidos('a@b.com', null));
    expect(conAmbos).toMatch(/^[0-9a-f]{64}$/);
  });

  it('sin correo usa el teléfono', () => {
    expect(claveDeRepetidos(null, '+5493415551212')).not.toBe(
      claveDeRepetidos('a@b.com', null),
    );
    expect(claveDeRepetidos(null, '+5493415551212')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('sin ninguno de los dos no hay clave', () => {
    expect(claveDeRepetidos(null, null)).toBeNull();
  });

  it('un correo y un teléfono distintos dan claves distintas', () => {
    expect(claveDeRepetidos('a@b.com', null)).not.toBe(
      claveDeRepetidos('c@d.com', null),
    );
  });
});
