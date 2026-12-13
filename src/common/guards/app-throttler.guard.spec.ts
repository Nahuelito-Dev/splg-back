import type { ExecutionContext } from '@nestjs/common';
import {
  AppThrottlerGuard,
  THROTTLER_ALTA_POR_IP,
  THROTTLER_SUBIDAS,
  esAltaDeCuenta,
  esRutaDeAcceso,
  esRutaDeSubida,
} from './app-throttler.guard';

const contexto = (
  metodo: string,
  contentType?: string,
  tipo = 'http',
): ExecutionContext =>
  ({
    getType: () => tipo,
    switchToHttp: () => ({
      getRequest: () => ({
        method: metodo,
        headers: contentType ? { 'content-type': contentType } : {},
      }),
    }),
  }) as unknown as ExecutionContext;

describe('esRutaDeSubida', () => {
  it.each(['POST', 'PUT', 'PATCH'])('%s multipart es una subida', (m) => {
    expect(esRutaDeSubida(contexto(m, 'multipart/form-data; boundary=x'))).toBe(
      true,
    );
  });

  it('un JSON, un GET o un contexto que no es HTTP no lo son', () => {
    expect(esRutaDeSubida(contexto('POST', 'application/json'))).toBe(false);
    expect(esRutaDeSubida(contexto('GET', 'multipart/form-data'))).toBe(false);
    expect(esRutaDeSubida(contexto('POST'))).toBe(false);
    expect(esRutaDeSubida(contexto('PUT', 'multipart/form-data', 'ws'))).toBe(
      false,
    );
  });
});

describe('AppThrottlerGuard · cupo de subidas', () => {
  class Visible extends AppThrottlerGuard {
    clave(c: ExecutionContext, sufijo: string, nombre: string) {
      return this.generateKey(c, sufijo, nombre);
    }
  }
  const guard = Object.create(Visible.prototype) as Visible;

  it('el cupo de subidas es por sesión, el mismo en todas las rutas', () => {
    const a = guard.clave(contexto('PUT'), 'sesion:abc', THROTTLER_SUBIDAS);
    const b = guard.clave(contexto('POST'), 'sesion:abc', THROTTLER_SUBIDAS);
    const otra = guard.clave(contexto('PUT'), 'sesion:xyz', THROTTLER_SUBIDAS);
    expect(a).toBe(b);
    expect(a).not.toBe(otra);
  });
});

const peticion = (
  metodo: string,
  ruta: string,
  ip = '10.0.0.1',
): ExecutionContext =>
  ({
    getType: () => 'http',
    switchToHttp: () => ({
      getRequest: () => ({
        method: metodo,
        route: { path: ruta },
        ip,
        headers: {},
      }),
    }),
  }) as unknown as ExecutionContext;

describe('esAltaDeCuenta', () => {
  it.each([
    '/api/v1/auth/registro',
    '/api/v3/auth/registro',
    '/api/v3/auth/registro/google',
    '/api/v1/users/customer-registration',
  ])('POST %s es un alta', (ruta) => {
    expect(esAltaDeCuenta(peticion('POST', ruta))).toBe(true);
  });

  it('un GET, otra ruta o un contexto que no es HTTP no lo son', () => {
    expect(
      esAltaDeCuenta(peticion('GET', '/api/v3/auth/registro/versiones')),
    ).toBe(false);
    expect(esAltaDeCuenta(peticion('POST', '/api/v1/auth/login'))).toBe(false);
    expect(esAltaDeCuenta(peticion('POST', '/api/v1/users'))).toBe(false);
    expect(
      esAltaDeCuenta({ getType: () => 'ws' } as unknown as ExecutionContext),
    ).toBe(false);
  });

  it('el login del panel retirado ya no cuenta como ruta de acceso', () => {
    expect(esRutaDeAcceso(peticion('POST', '/api/v1/auth/login'))).toBe(true);
    expect(
      esRutaDeAcceso(peticion('POST', '/api/v1/auth/login/dashboard')),
    ).toBe(false);
  });
});

describe('AppThrottlerGuard · techo por IP de las altas', () => {
  class Visible extends AppThrottlerGuard {
    clave(c: ExecutionContext, sufijo: string, nombre: string) {
      return this.generateKey(c, sufijo, nombre);
    }
  }
  const guard = Object.create(Visible.prototype) as Visible;

  it('es el mismo para todas las rutas de alta de una IP y distinto entre IP', () => {
    const a = guard.clave(
      peticion('POST', '/api/v1/auth/registro'),
      'ip:x',
      THROTTLER_ALTA_POR_IP,
    );
    const b = guard.clave(
      peticion('POST', '/api/v1/users/customer-registration'),
      'ip:x',
      THROTTLER_ALTA_POR_IP,
    );
    const otraIp = guard.clave(
      peticion('POST', '/api/v1/auth/registro', '10.0.0.2'),
      'ip:x',
      THROTTLER_ALTA_POR_IP,
    );
    expect(a).toBe(b);
    expect(a).not.toBe(otraIp);
  });

  it('no depende del token: el sufijo (sesión) no cambia la clave', () => {
    const ctx = peticion('POST', '/api/v1/auth/registro');
    expect(guard.clave(ctx, 'sesion:uno', THROTTLER_ALTA_POR_IP)).toBe(
      guard.clave(ctx, 'sesion:otro', THROTTLER_ALTA_POR_IP),
    );
  });
});
