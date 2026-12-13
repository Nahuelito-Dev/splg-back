import { validarCredencial } from './credencial-de-correo';

describe('validarCredencial', () => {
  it('acepta los datos cerrados de cada plantilla', () => {
    expect(() =>
      validarCredencial({
        template: 'password-reset',
        params: { email: 'maria.fernandez.rodriguez@dominio.com' },
      }),
    ).not.toThrow();
    expect(() =>
      validarCredencial({
        template: 'email-verification',
        params: { displayName: 'Ana' },
      }),
    ).not.toThrow();
  });

  it('rechaza una plantilla que no lleva credencial o que no existe', () => {
    expect(() =>
      validarCredencial({ template: 'welcome', params: {} }),
    ).toThrow('no está habilitada');
    expect(() =>
      validarCredencial({ template: 'constructor', params: {} }),
    ).toThrow('no está habilitada');
  });

  it.each([
    ['resetLink', 'https://app/reset'],
    ['oobCode', 'abc'],
    ['token', 'abc'],
    ['url', 'x'],
  ])('rechaza la clave no permitida %s', (clave, valor) => {
    expect(() =>
      validarCredencial({
        template: 'password-reset',
        params: { email: 'a@b.com', [clave]: valor },
      }),
    ).toThrow('no puede guardarse');
  });

  it.each([
    'https://splg.test/__/auth/action?oobCode=SECRETO',
    'http://x.com',
    'algo oobCode=1',
    'x?mode=resetPassword',
  ])('rechaza un valor con aspecto de enlace o token (%s)', (valor) => {
    expect(() =>
      validarCredencial({
        template: 'email-verification',
        params: { displayName: valor },
      }),
    ).toThrow('enlace o un token');
  });

  it('rechaza un token opaco disfrazado de nombre y un email que no es un correo', () => {
    expect(() =>
      validarCredencial({
        template: 'email-verification',
        params: {
          displayName: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0',
        },
      }),
    ).toThrow('enlace o un token');
    expect(() =>
      validarCredencial({
        template: 'password-reset',
        params: { email: 'c2VjcmV0b19vcGFjb19kZV9wcnVlYmE' },
      }),
    ).toThrow('enlace o un token');
  });

  it('acepta nombres compuestos y correos largos', () => {
    expect(() =>
      validarCredencial({
        template: 'email-verification',
        params: { displayName: 'María José Pérez-Gómez de la Fuente' },
      }),
    ).not.toThrow();
    expect(() =>
      validarCredencial({
        template: 'password-reset',
        params: { email: 'nombre.segundonombre.apellido.largo@empresa.com.ar' },
      }),
    ).not.toThrow();
  });

  it('rechaza un valor que no es texto o es larguísimo', () => {
    expect(() =>
      validarCredencial({
        template: 'email-verification',
        params: { displayName: 5 as unknown as string },
      }),
    ).toThrow('texto corto');
    expect(() =>
      validarCredencial({
        template: 'email-verification',
        params: { displayName: 'x'.repeat(201) },
      }),
    ).toThrow('texto corto');
  });
});
