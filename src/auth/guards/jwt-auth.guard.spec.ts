import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AuthGuard } from './jwt-auth.guard';
import { AuthService, MENSAJE_TOKEN_INVALIDO } from '../auth.service';
import { UsersService } from '../../users/users.service';
import { DistributorService } from '../../distributor/distributor.service';
import { RoleType } from '../../common/constants/role-type.enum';
import { User } from '../../users/entities/user.entity';
import {
  Public,
  PublicIdentificable,
} from '../../common/decorators/isPublic.decorator';
import { AuditaIngresoFallido } from '../../common/decorators/audita-ingreso-fallido.decorator';
import { SoloIdentidadFirebase } from '../../common/decorators/solo-identidad-firebase.decorator';
import { SinDistribuidora } from '../../common/decorators/sin-distribuidora.decorator';
import { AdmiteClienteVetado } from '../../common/decorators/admite-cliente-vetado.decorator';
import { Auth } from '../../common/decorators/auth.decorator';
import { soporteTerminado } from '../../common/errors/soporte';
import { SupportSessionResolver } from '../../support/application/support-session.resolver';
import { VetoDeClientesService } from '../../customer/veto/veto-de-clientes.service';
import { identidadPorCorreo } from '../testing/identidad-por-correo';
import { IdentidadDeSesionService } from '../identidad/identidad-de-sesion.service';
import { IngresosFallidosService } from '../sesion/ingresos-fallidos.service';
import { SinControlDeSesion } from '../sesion/sin-control-de-sesion.decorator';
import { AuthModule } from '../auth.module';
import { ControlDeSesionService } from '../sesion/control-de-sesion.service';
import { controlDeSesionInerte } from '../testing/control-de-sesion-inerte';

/** El veto de clientes: por omisión nadie está vetado. */
function vetosDe(vetados: string[] = []): VetoDeClientesService {
  return {
    estaVetado: jest.fn((userId: string) =>
      Promise.resolve(vetados.includes(userId)),
    ),
  } as unknown as VetoDeClientesService;
}

/** El registro de ingresos fallidos, sin nada que contar. */
function ingresosFallidosNoUsado(): IngresosFallidosService {
  return {
    registrar: jest.fn().mockResolvedValue(undefined),
  } as unknown as IngresosFallidosService;
}

/** Un resolvedor de sesiones de soporte que falla si alguien lo llama. */
function soporteNoUsado(): SupportSessionResolver {
  return {
    vigente: jest.fn(() => {
      throw new Error('no debería consultar la sesión de soporte');
    }),
  } as unknown as SupportSessionResolver;
}

/** La marca va en la CLASE, no en el método: así la prueba exige que el guard
 * la busque con `getAllAndOverride` sobre handler Y clase (si sólo mirara el
 * handler, quedaría ignorada en silencio). */
@SinDistribuidora()
class ControladorMarcadoEnClase {
  metodo(): void {}
}

class ControladorSinMarca {
  metodo(): void {}
}

class ControladorPublicoIdentificable {
  @PublicIdentificable()
  metodo(): void {}
}

function contextoCon(
  request: Request,
  Controller: new () => { metodo: () => void } = ControladorSinMarca,
): ExecutionContext {
  const instancia = new Controller();
  return {
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => instancia.metodo,
    getClass: () => Controller,
  } as unknown as ExecutionContext;
}

function requestCon(headers: Record<string, string>): Request {
  return { headers, method: 'GET', url: '/auth' } as unknown as Request;
}

const headerConDistribuidoraInexistente = {
  authorization: 'Bearer token-valido',
  'x-client-source': 'panel-app',
  'x-distributor': 'distribuidora-que-no-existe',
};

/**
 * `@SinDistribuidora()` ignora sólo el HEADER `X-Distributor`, no el tenant:
 *  - customer/super_admin resuelven por header → con la marca, se comportan
 *    como si no hubiese header (null, sin validar nada contra la base).
 *  - admin/delivery NUNCA leen el header (su distribuidora sale siempre de
 *    su perfil): la marca no les cambia nada, y si no tienen distribuidora
 *    asignada siguen rechazados igual que sin la marca.
 * Se usa un `Reflector` real (no mockeado) para probar de verdad que
 * `getAllAndOverride` encuentra la marca puesta en la CLASE del controller.
 */
describe('AuthGuard — @SinDistribuidora() ignora el header, no el tenant', () => {
  const reflector = new Reflector();
  let authService: { decodeToken: jest.Mock };
  let usersService: { findOneByEmail: jest.Mock };
  let distributorService: {
    findBySlug: jest.Mock;
    assertActive: jest.Mock;
    empresaPropiaVigente: jest.Mock;
  };
  let guard: AuthGuard;

  const superAdmin = {
    email: 'super@splg.com',
    blocked: false,
    role: { type: RoleType.SUPER_ADMIN },
  } as unknown as User;

  const adminConDistribuidora = {
    email: 'admin@splg.com',
    blocked: false,
    role: { type: RoleType.ADMIN },
    admins: [{ distributorId: 'distribuidora-del-admin' }],
  } as unknown as User;

  const adminSinDistribuidora = {
    email: 'admin-huerfano@splg.com',
    blocked: false,
    role: { type: RoleType.ADMIN },
    admins: [],
  } as unknown as User;

  beforeEach(() => {
    authService = { decodeToken: jest.fn() };
    usersService = { findOneByEmail: jest.fn() };
    distributorService = {
      findBySlug: jest.fn(),
      assertActive: jest.fn(),
      empresaPropiaVigente: jest.fn().mockResolvedValue(null),
    };
    guard = new AuthGuard(
      reflector,
      authService as unknown as AuthService,
      usersService as unknown as UsersService,
      distributorService as unknown as DistributorService,
      soporteNoUsado(),
      identidadPorCorreo((email) =>
        (usersService.findOneByEmail as (e: string) => Promise<User>)(email),
      ),
      vetosDe(),
      ingresosFallidosNoUsado(),
      controlDeSesionInerte(),
    );
  });

  function loguearComo(usuario: User): void {
    authService.decodeToken.mockResolvedValue({
      email: usuario.email,
      user: 'u1',
      sub: 'u1',
    });
    usersService.findOneByEmail.mockResolvedValue(usuario);
  }

  it('super admin CON la marca: un X-Distributor inexistente no rompe la request (queda null)', async () => {
    loguearComo(superAdmin);
    const request = requestCon(headerConDistribuidoraInexistente);

    await expect(
      guard.canActivate(contextoCon(request, ControladorMarcadoEnClase)),
    ).resolves.toBe(true);

    expect(request.distributorId).toBeNull();
    expect(distributorService.findBySlug).not.toHaveBeenCalled();
    expect(distributorService.assertActive).not.toHaveBeenCalled();
    expect(distributorService.empresaPropiaVigente).not.toHaveBeenCalled();
  });

  it('super admin SIN la marca: el X-Distributor ya no se lee (modo soporte): queda null', async () => {
    loguearComo(superAdmin);
    distributorService.findBySlug.mockRejectedValue(new NotFoundException());
    const request = requestCon(headerConDistribuidoraInexistente);

    await expect(
      guard.canActivate(contextoCon(request, ControladorSinMarca)),
    ).resolves.toBe(true);
    expect(request.distributorId).toBeNull();
    expect(request.ownedCompanyId).toBeUndefined();
    expect(distributorService.findBySlug).not.toHaveBeenCalled();
    // Sólo se pregunta si es una empresa propia de la plataforma (no lo es).
    expect(distributorService.empresaPropiaVigente).toHaveBeenCalledWith(
      'distribuidora-que-no-existe',
    );
  });

  it('cliente SIN la marca: el mismo header inexistente sigue rompiendo la request', async () => {
    loguearComo({
      email: 'cliente@splg.com',
      blocked: false,
      role: { type: RoleType.CUSTOMER },
    } as unknown as User);
    distributorService.findBySlug.mockRejectedValue(new NotFoundException());
    const request = requestCon({
      ...headerConDistribuidoraInexistente,
      'x-client-source': 'customer-app',
    });

    await expect(
      guard.canActivate(contextoCon(request, ControladorSinMarca)),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('admin CON la marca: sigue acotado a SU distribuidora (la marca no lo cruza de tenant)', async () => {
    loguearComo(adminConDistribuidora);
    const request = requestCon(headerConDistribuidoraInexistente);

    await expect(
      guard.canActivate(contextoCon(request, ControladorMarcadoEnClase)),
    ).resolves.toBe(true);

    expect(request.distributorId).toBe('distribuidora-del-admin');
    // El admin nunca depende del header: ni con la marca ni sin ella se
    // valida contra la base.
    expect(distributorService.findBySlug).not.toHaveBeenCalled();
    expect(distributorService.assertActive).not.toHaveBeenCalled();
  });

  it('admin sin distribuidora en el perfil: CON la marca sigue rechazado (no se degrada a cross-tenant)', async () => {
    loguearComo(adminSinDistribuidora);
    const request = requestCon(headerConDistribuidoraInexistente);

    await expect(
      guard.canActivate(contextoCon(request, ControladorMarcadoEnClase)),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

describe('AuthGuard — @PublicIdentificable()', () => {
  const reflector = new Reflector();
  let authService: { decodeToken: jest.Mock };
  let usersService: { findOneByEmail: jest.Mock };
  let distributorService: {
    findBySlug: jest.Mock;
    assertActive: jest.Mock;
    empresaPropiaVigente: jest.Mock;
  };
  let guard: AuthGuard;

  const admin = {
    email: 'admin@splg.com',
    blocked: false,
    role: { type: RoleType.ADMIN },
    admins: [{ distributorId: 'distribuidora-del-admin' }],
  } as unknown as User;

  beforeEach(() => {
    authService = { decodeToken: jest.fn() };
    usersService = { findOneByEmail: jest.fn() };
    distributorService = {
      findBySlug: jest.fn(),
      assertActive: jest.fn(),
      empresaPropiaVigente: jest.fn().mockResolvedValue(null),
    };
    guard = new AuthGuard(
      reflector,
      authService as unknown as AuthService,
      usersService as unknown as UsersService,
      distributorService as unknown as DistributorService,
      soporteNoUsado(),
      identidadPorCorreo((email) =>
        (usersService.findOneByEmail as (e: string) => Promise<User>)(email),
      ),
      vetosDe(),
      ingresosFallidosNoUsado(),
      controlDeSesionInerte(),
    );
  });

  const conToken = {
    authorization: 'Bearer token-valido',
    'x-client-source': 'panel-app',
  };

  it('con token de un admin deja su distribuidora en la request', async () => {
    authService.decodeToken.mockResolvedValue({ email: admin.email });
    usersService.findOneByEmail.mockResolvedValue(admin);
    const request = requestCon(conToken);

    await expect(
      guard.canActivate(contextoCon(request, ControladorPublicoIdentificable)),
    ).resolves.toBe(true);

    expect(request.distributorId).toBe('distribuidora-del-admin');
  });

  it('sin token queda anónima: distributorId null y no rechaza', async () => {
    const request = requestCon({});

    await expect(
      guard.canActivate(contextoCon(request, ControladorPublicoIdentificable)),
    ).resolves.toBe(true);

    expect(request.distributorId).toBeNull();
    expect(authService.decodeToken).not.toHaveBeenCalled();
  });

  it('con un token inválido tampoco rechaza: queda anónima', async () => {
    authService.decodeToken.mockRejectedValue(
      new UnauthorizedException('token vencido'),
    );
    const request = requestCon(conToken);

    await expect(
      guard.canActivate(contextoCon(request, ControladorPublicoIdentificable)),
    ).resolves.toBe(true);

    expect(request.distributorId).toBeNull();
    expect(request.user).toBeUndefined();
  });

  it('una caída de la base NO se confunde con "sin sesión": se propaga', async () => {
    authService.decodeToken.mockResolvedValue({ email: admin.email });
    usersService.findOneByEmail.mockRejectedValue(
      new Error('connection terminated'),
    );
    const request = requestCon(conToken);

    await expect(
      guard.canActivate(contextoCon(request, ControladorPublicoIdentificable)),
    ).rejects.toThrow('connection terminated');
  });

  it('un usuario inexistente (404 del servicio) sí queda anónimo', async () => {
    authService.decodeToken.mockResolvedValue({ email: admin.email });
    usersService.findOneByEmail.mockRejectedValue(new NotFoundException());
    const request = requestCon(conToken);

    await expect(
      guard.canActivate(contextoCon(request, ControladorPublicoIdentificable)),
    ).resolves.toBe(true);
    expect(request.distributorId).toBeNull();
  });

  it('una ruta @Public común no mira el token', async () => {
    const request = requestCon(conToken);
    class Comun {
      @Public()
      metodo(): void {}
    }
    await expect(guard.canActivate(contextoCon(request, Comun))).resolves.toBe(
      true,
    );
    expect(authService.decodeToken).not.toHaveBeenCalled();
    expect('distributorId' in request).toBe(false);
  });
});

describe('AuthGuard — mensajes del 401', () => {
  const reflector = new Reflector();
  let authService: { decodeToken: jest.Mock };
  let usersService: { findOneByEmail: jest.Mock };
  let guard: AuthGuard;

  const cabeceras = {
    authorization: 'Bearer token',
    'x-client-source': 'panel-app',
  };

  beforeEach(() => {
    authService = { decodeToken: jest.fn() };
    usersService = { findOneByEmail: jest.fn() };
    guard = new AuthGuard(
      reflector,
      authService as unknown as AuthService,
      usersService as unknown as UsersService,
      {} as unknown as DistributorService,
      soporteNoUsado(),
      identidadPorCorreo((email) =>
        (usersService.findOneByEmail as (e: string) => Promise<User>)(email),
      ),
      vetosDe(),
      ingresosFallidosNoUsado(),
      controlDeSesionInerte(),
    );
  });

  it('sin token: «Falta el token de acceso»', async () => {
    const request = requestCon({ 'x-client-source': 'panel-app' });

    await expect(guard.canActivate(contextoCon(request))).rejects.toThrow(
      new UnauthorizedException('Falta el token de acceso'),
    );
  });

  it('token sin correo: el mismo texto de token inválido que auth.service', async () => {
    authService.decodeToken.mockResolvedValue({});

    await expect(
      guard.canActivate(contextoCon(requestCon(cabeceras))),
    ).rejects.toThrow(new UnauthorizedException(MENSAJE_TOKEN_INVALIDO));
  });

  it('login de un usuario sin rol: «Tu usuario no tiene un rol asignado»', async () => {
    usersService.findOneByEmail.mockResolvedValue({
      email: 'x@splg.com',
      blocked: false,
    });
    const request = {
      headers: { 'x-client-source': 'panel-app' },
      method: 'POST',
      url: '/auth/login',
      body: { email: 'x@splg.com' },
    } as unknown as Request;

    await expect(guard.canActivate(contextoCon(request))).rejects.toThrow(
      new UnauthorizedException('Tu usuario no tiene un rol asignado'),
    );
  });

  it('token válido de un usuario sin rol: el 401 no da pistas de más', async () => {
    authService.decodeToken.mockResolvedValue({ email: 'x@splg.com' });
    usersService.findOneByEmail.mockResolvedValue({
      email: 'x@splg.com',
      blocked: false,
    });

    await expect(
      guard.canActivate(contextoCon(requestCon(cabeceras))),
    ).rejects.toThrow(
      'Usuario inexistente o sin un rol válido para esta aplicación',
    );
  });
});

@Auth(RoleType.SUPER_ADMIN)
class ControladorDePlataforma {
  metodo(): void {}
}

/**
 * Modo soporte: el super admin no lee `X-Distributor`; con `X-Support-Session`
 * en una ruta de empresa o de las dos, el tenant es el de la sesión.
 */
describe('AuthGuard — modo soporte del super admin', () => {
  const reflector = new Reflector();
  let authService: { decodeToken: jest.Mock };
  let usersService: { findOneByEmail: jest.Mock };
  let distributorService: {
    findBySlug: jest.Mock;
    assertActive: jest.Mock;
    empresaPropiaVigente: jest.Mock;
  };
  let soporte: { vigente: jest.Mock };
  let guard: AuthGuard;

  const superAdmin = {
    userId: 'super-1',
    email: 'super@splg.com',
    blocked: false,
    role: { type: RoleType.SUPER_ADMIN },
  } as unknown as User;
  const sesion = {
    id: '11111111-1111-4111-8111-111111111111',
    distributorId: 'empresa-de-la-sesion',
    scope: [],
    expiresAt: new Date('2026-11-13T20:00:00Z'),
  };
  const conSesion = {
    authorization: 'Bearer token-valido',
    'x-client-source': 'panel-app',
    'x-distributor': 'otra-empresa',
    'x-support-session': sesion.id,
  };

  beforeEach(() => {
    authService = { decodeToken: jest.fn() };
    usersService = { findOneByEmail: jest.fn() };
    distributorService = {
      findBySlug: jest.fn(),
      assertActive: jest.fn(),
      empresaPropiaVigente: jest.fn().mockResolvedValue(null),
    };
    soporte = { vigente: jest.fn().mockResolvedValue(sesion) };
    guard = new AuthGuard(
      reflector,
      authService as unknown as AuthService,
      usersService as unknown as UsersService,
      distributorService as unknown as DistributorService,
      soporte as unknown as SupportSessionResolver,
      identidadPorCorreo((email) =>
        (usersService.findOneByEmail as (e: string) => Promise<User>)(email),
      ),
      vetosDe(),
      ingresosFallidosNoUsado(),
      controlDeSesionInerte(),
    );
  });

  function loguearComo(usuario: User): void {
    authService.decodeToken.mockResolvedValue({ email: usuario.email });
    usersService.findOneByEmail.mockResolvedValue(usuario);
  }

  it('ruta de empresa con sesión: el tenant es el de la sesión, no el del X-Distributor', async () => {
    loguearComo(superAdmin);
    const request = requestCon(conSesion);

    await expect(
      guard.canActivate(contextoCon(request, ControladorSinMarca)),
    ).resolves.toBe(true);

    expect(soporte.vigente).toHaveBeenCalledWith(sesion.id, 'super-1');
    expect(request.distributorId).toBe('empresa-de-la-sesion');
    expect(request.supportSession).toEqual(sesion);
    expect(request.user?.distributor_id).toBe('empresa-de-la-sesion');
    expect(request.user?.support_session_id).toBe(sesion.id);
    expect(distributorService.findBySlug).not.toHaveBeenCalled();
  });

  it('sin el encabezado de soporte: sin tenant ni sesión', async () => {
    loguearComo(superAdmin);
    const request = requestCon({
      authorization: 'Bearer token-valido',
      'x-client-source': 'panel-app',
      'x-distributor': 'otra-empresa',
    });

    await expect(
      guard.canActivate(contextoCon(request, ControladorSinMarca)),
    ).resolves.toBe(true);
    expect(request.distributorId).toBeNull();
    expect(request.supportSession).toBeUndefined();
    expect(request.user?.support_session_id).toBeNull();
    expect(soporte.vigente).not.toHaveBeenCalled();
  });

  it('ruta de plataforma: la sesión no se mira (tenant null)', async () => {
    loguearComo(superAdmin);
    const request = requestCon(conSesion);

    await expect(
      guard.canActivate(contextoCon(request, ControladorDePlataforma)),
    ).resolves.toBe(true);
    expect(soporte.vigente).not.toHaveBeenCalled();
    expect(request.distributorId).toBeNull();
    expect(request.supportSession).toBeUndefined();
  });

  it('ruta @SinDistribuidora: la sesión tampoco se mira', async () => {
    loguearComo(superAdmin);
    const request = requestCon(conSesion);

    await expect(
      guard.canActivate(contextoCon(request, ControladorMarcadoEnClase)),
    ).resolves.toBe(true);
    expect(soporte.vigente).not.toHaveBeenCalled();
    expect(request.distributorId).toBeNull();
  });

  it('una sesión terminada corta la request con el 403 del resolvedor', async () => {
    loguearComo(superAdmin);
    soporte.vigente.mockRejectedValue(soporteTerminado());
    const request = requestCon(conSesion);

    await expect(
      guard.canActivate(contextoCon(request, ControladorSinMarca)),
    ).rejects.toMatchObject({
      response: { statusCode: 403, code: 'SUPPORT_SESSION_ENDED' },
    });
    expect(request.supportSession).toBeUndefined();
  });

  it('un admin que manda X-Support-Session: se ignora, sigue en su distribuidora', async () => {
    loguearComo({
      userId: 'admin-1',
      email: 'admin@splg.com',
      blocked: false,
      role: { type: RoleType.ADMIN },
      admins: [{ distributorId: 'distribuidora-del-admin' }],
    } as unknown as User);
    const request = requestCon(conSesion);

    await expect(
      guard.canActivate(contextoCon(request, ControladorSinMarca)),
    ).resolves.toBe(true);
    expect(soporte.vigente).not.toHaveBeenCalled();
    expect(request.distributorId).toBe('distribuidora-del-admin');
    expect(request.supportSession).toBeUndefined();
  });
});

describe('AuthGuard — empresa propia de la plataforma', () => {
  const reflector = new Reflector();
  let authService: { decodeToken: jest.Mock };
  let usersService: { findOneByEmail: jest.Mock };
  let distributorService: {
    findBySlug: jest.Mock;
    assertActive: jest.Mock;
    empresaPropiaVigente: jest.Mock;
  };
  let soporte: { vigente: jest.Mock };
  let guard: AuthGuard;

  const superAdmin = {
    userId: 'super-1',
    email: 'super@splg.com',
    blocked: false,
    role: { type: RoleType.SUPER_ADMIN },
  } as unknown as User;
  const PROPIA = 'id-de-la-propia';
  const conHeader = (xDistributor: string, extra: object = {}) => ({
    authorization: 'Bearer token-valido',
    'x-client-source': 'panel-app',
    'x-distributor': xDistributor,
    ...extra,
  });

  beforeEach(() => {
    authService = { decodeToken: jest.fn() };
    usersService = { findOneByEmail: jest.fn() };
    distributorService = {
      findBySlug: jest.fn(),
      assertActive: jest.fn(),
      // Sólo `prueba-orixtech` es propia (vigente); el resto no.
      empresaPropiaVigente: jest.fn((ref: string) =>
        Promise.resolve(ref === 'prueba-orixtech' ? PROPIA : null),
      ),
    };
    soporte = {
      vigente: jest.fn().mockResolvedValue({
        id: '11111111-1111-4111-8111-111111111111',
        distributorId: 'empresa-de-la-sesion',
        scope: [],
        expiresAt: new Date('2099-01-01T00:00:00Z'),
      }),
    };
    guard = new AuthGuard(
      reflector,
      authService as unknown as AuthService,
      usersService as unknown as UsersService,
      distributorService as unknown as DistributorService,
      soporte as unknown as SupportSessionResolver,
      identidadPorCorreo((email) =>
        (usersService.findOneByEmail as (e: string) => Promise<User>)(email),
      ),
      vetosDe(),
      ingresosFallidosNoUsado(),
      controlDeSesionInerte(),
    );
  });

  function loguearComo(usuario: User): void {
    authService.decodeToken.mockResolvedValue({ email: usuario.email });
    usersService.findOneByEmail.mockResolvedValue(usuario);
  }

  it('el X-Distributor de una propia fija el tenant y marca la request', async () => {
    loguearComo(superAdmin);
    const request = requestCon(conHeader('prueba-orixtech'));

    await expect(
      guard.canActivate(contextoCon(request, ControladorSinMarca)),
    ).resolves.toBe(true);
    expect(request.distributorId).toBe(PROPIA);
    expect(request.ownedCompanyId).toBe(PROPIA);
    expect(request.supportSession).toBeUndefined();
    expect(request.user).toMatchObject({
      role: RoleType.ADMIN,
      distributor_id: PROPIA,
      actuaComoEmpresaPropia: true,
      actor_real_role: RoleType.SUPER_ADMIN,
      support_session_id: null,
    });
  });

  it('el X-Distributor de una empresa que no es propia no abre nada', async () => {
    loguearComo(superAdmin);
    const request = requestCon(conHeader('gas-andino'));

    await expect(
      guard.canActivate(contextoCon(request, ControladorSinMarca)),
    ).resolves.toBe(true);
    expect(request.distributorId).toBeNull();
    expect(request.ownedCompanyId).toBeUndefined();
    expect(request.user).toMatchObject({
      distributor_id: null,
      actuaComoEmpresaPropia: false,
    });
    // Ni siquiera se valida como lo haría un cliente.
    expect(distributorService.findBySlug).not.toHaveBeenCalled();
    expect(distributorService.assertActive).not.toHaveBeenCalled();
  });

  it('con X-Support-Session manda la sesión: el X-Distributor de la propia no se mira', async () => {
    loguearComo(superAdmin);
    const request = requestCon(
      conHeader('prueba-orixtech', {
        'x-support-session': '11111111-1111-4111-8111-111111111111',
      }),
    );

    await expect(
      guard.canActivate(contextoCon(request, ControladorSinMarca)),
    ).resolves.toBe(true);
    expect(request.distributorId).toBe('empresa-de-la-sesion');
    expect(request.ownedCompanyId).toBeUndefined();
    expect(request.user?.actuaComoEmpresaPropia).toBe(false);
    expect(distributorService.empresaPropiaVigente).not.toHaveBeenCalled();
  });

  it('una ruta de plataforma no mira el X-Distributor (tenant null)', async () => {
    loguearComo(superAdmin);
    const request = requestCon(conHeader('prueba-orixtech'));

    await expect(
      guard.canActivate(contextoCon(request, ControladorDePlataforma)),
    ).resolves.toBe(true);
    expect(request.distributorId).toBeNull();
    expect(request.ownedCompanyId).toBeUndefined();
    expect(distributorService.empresaPropiaVigente).not.toHaveBeenCalled();
  });

  it('una ruta @SinDistribuidora tampoco', async () => {
    loguearComo(superAdmin);
    const request = requestCon(conHeader('prueba-orixtech'));

    await expect(
      guard.canActivate(contextoCon(request, ControladorMarcadoEnClase)),
    ).resolves.toBe(true);
    expect(request.distributorId).toBeNull();
    expect(distributorService.empresaPropiaVigente).not.toHaveBeenCalled();
  });

  it('un admin de otra empresa con el X-Distributor de la propia sigue en la suya', async () => {
    loguearComo({
      userId: 'admin-1',
      email: 'admin@splg.com',
      blocked: false,
      role: { type: RoleType.ADMIN },
      admins: [{ distributorId: 'distribuidora-del-admin' }],
    } as unknown as User);
    const request = requestCon(conHeader('prueba-orixtech'));

    await expect(
      guard.canActivate(contextoCon(request, ControladorSinMarca)),
    ).resolves.toBe(true);
    expect(request.distributorId).toBe('distribuidora-del-admin');
    expect(request.ownedCompanyId).toBeUndefined();
    expect(distributorService.empresaPropiaVigente).not.toHaveBeenCalled();
  });

  it('un cliente con el X-Distributor de la propia la elige como cliente, sin marca', async () => {
    loguearComo({
      userId: 'cliente-1',
      email: 'cliente@splg.com',
      blocked: false,
      role: { type: RoleType.CUSTOMER },
    } as unknown as User);
    distributorService.findBySlug.mockResolvedValue({ distributorId: PROPIA });
    const request = requestCon({
      ...conHeader('prueba-orixtech'),
      'x-client-source': 'customer-app',
    });

    await expect(
      guard.canActivate(contextoCon(request, ControladorSinMarca)),
    ).resolves.toBe(true);
    expect(request.distributorId).toBe(PROPIA);
    expect(request.ownedCompanyId).toBeUndefined();
    expect(request.user?.actuaComoEmpresaPropia).toBe(false);
  });
});

/** El cuerpo del 401 que rechaza el guard, o `null` si no rechazó. */
async function rechazo(
  promesa: Promise<unknown>,
): Promise<{ statusCode: number; message: string; code?: string } | null> {
  try {
    await promesa;
    return null;
  } catch (error) {
    if (!(error instanceof UnauthorizedException)) throw error;
    return error.getResponse() as {
      statusCode: number;
      message: string;
      code?: string;
    };
  }
}

/**
 * Cada rechazo del guard conserva el texto y el status de siempre y suma un
 * `code` fijo, que es lo que el panel y las apps mapean a un mensaje.
 */
describe('AuthGuard — cada 401 trae su código', () => {
  const reflector = new Reflector();
  let authService: { decodeToken: jest.Mock };
  let usersService: { findOneByEmail: jest.Mock };
  let distributorService: { findBySlug: jest.Mock; assertActive: jest.Mock };
  let guard: AuthGuard;

  const conToken = (origen: string, extra: Record<string, string> = {}) =>
    requestCon({
      authorization: 'Bearer token',
      'x-client-source': origen,
      ...extra,
    });

  const cuenta = (datos: Record<string, unknown>) =>
    ({ email: 'x@splg.com', blocked: false, ...datos }) as unknown as User;

  beforeEach(() => {
    authService = {
      decodeToken: jest.fn().mockResolvedValue({ email: 'x@splg.com' }),
    };
    usersService = { findOneByEmail: jest.fn() };
    distributorService = {
      findBySlug: jest.fn().mockRejectedValue(new NotFoundException()),
      assertActive: jest.fn(),
    };
    guard = new AuthGuard(
      reflector,
      authService as unknown as AuthService,
      usersService as unknown as UsersService,
      distributorService as unknown as DistributorService,
      soporteNoUsado(),
      identidadPorCorreo((email) =>
        (usersService.findOneByEmail as (e: string) => Promise<User>)(email),
      ),
      vetosDe(),
      ingresosFallidosNoUsado(),
      controlDeSesionInerte(),
    );
  });

  it('sin X-Client-Source: MISSING_CLIENT_SOURCE', async () => {
    await expect(
      rechazo(guard.canActivate(contextoCon(requestCon({})))),
    ).resolves.toEqual({
      statusCode: 401,
      error: 'Unauthorized',
      message: 'Falta el encabezado X-Client-Source o no es válido',
      code: 'MISSING_CLIENT_SOURCE',
    });
  });

  it('un X-Client-Source desconocido: MISSING_CLIENT_SOURCE', async () => {
    await expect(
      rechazo(guard.canActivate(contextoCon(conToken('otra-app')))),
    ).resolves.toMatchObject({ code: 'MISSING_CLIENT_SOURCE' });
  });

  it('sin token: MISSING_TOKEN', async () => {
    await expect(
      rechazo(
        guard.canActivate(
          contextoCon(requestCon({ 'x-client-source': 'panel-app' })),
        ),
      ),
    ).resolves.toMatchObject({
      statusCode: 401,
      message: 'Falta el token de acceso',
      code: 'MISSING_TOKEN',
    });
  });

  it('login sin correo en el cuerpo: LOGIN_EMAIL_REQUIRED', async () => {
    const request = {
      headers: { 'x-client-source': 'panel-app' },
      method: 'POST',
      url: '/auth/login',
      body: {},
    } as unknown as Request;

    await expect(
      rechazo(guard.canActivate(contextoCon(request))),
    ).resolves.toMatchObject({
      statusCode: 401,
      message: 'Falta el correo para iniciar sesión',
      code: 'LOGIN_EMAIL_REQUIRED',
    });
  });

  it('login de un cliente en el panel: INVALID_CLIENT_SOURCE_ROLE con el texto de siempre', async () => {
    usersService.findOneByEmail.mockResolvedValue(
      cuenta({ role: { type: RoleType.CUSTOMER } }),
    );
    const request = {
      headers: { 'x-client-source': 'panel-app' },
      method: 'POST',
      url: '/auth/login',
      body: { email: 'x@splg.com' },
    } as unknown as Request;

    await expect(
      rechazo(guard.canActivate(contextoCon(request))),
    ).resolves.toMatchObject({
      statusCode: 401,
      message: 'Tu rol no tiene acceso a esta aplicación',
      code: 'INVALID_CLIENT_SOURCE_ROLE',
    });
  });

  it('token sin correo: TOKEN_INVALID', async () => {
    authService.decodeToken.mockResolvedValue({});

    await expect(
      rechazo(guard.canActivate(contextoCon(conToken('panel-app')))),
    ).resolves.toMatchObject({
      statusCode: 401,
      message: MENSAJE_TOKEN_INVALIDO,
      code: 'TOKEN_INVALID',
    });
  });

  it('el rechazo del token (vencido) pasa tal cual lo arma auth.service', async () => {
    const vencido = new UnauthorizedException({
      statusCode: 401,
      message: 'El token venció: volvé a iniciar sesión',
      code: 'auth/id-token-expired',
      authCode: 'TOKEN_EXPIRED',
    });
    authService.decodeToken.mockRejectedValue(vencido);

    await expect(
      guard.canActivate(contextoCon(conToken('panel-app'))),
    ).rejects.toBe(vencido);
  });

  it('token válido sin usuario: USER_NOT_FOUND', async () => {
    usersService.findOneByEmail.mockResolvedValue(null);

    await expect(
      rechazo(guard.canActivate(contextoCon(conToken('panel-app')))),
    ).resolves.toMatchObject({
      statusCode: 401,
      message: 'Usuario inexistente o sin un rol válido para esta aplicación',
      code: 'USER_NOT_FOUND',
    });
  });

  it('token válido de un usuario sin rol: USER_WITHOUT_ROLE, con el texto que no da pistas', async () => {
    usersService.findOneByEmail.mockResolvedValue(cuenta({}));

    await expect(
      rechazo(guard.canActivate(contextoCon(conToken('panel-app')))),
    ).resolves.toMatchObject({
      statusCode: 401,
      message: 'Usuario inexistente o sin un rol válido para esta aplicación',
      code: 'USER_WITHOUT_ROLE',
    });
  });

  it.each([
    ['un cliente en el panel', RoleType.CUSTOMER, 'panel-app'],
    ['un chofer en el panel', RoleType.DELIVERY, 'panel-app'],
    ['un admin en la app del cliente', RoleType.ADMIN, 'customer-app'],
    ['un cliente en la app del chofer', RoleType.CUSTOMER, 'driver-app'],
    [
      'un super admin en la app del chofer',
      RoleType.SUPER_ADMIN,
      'delivery-app',
    ],
  ])('%s: INVALID_CLIENT_SOURCE_ROLE', async (_caso, rol, origen) => {
    usersService.findOneByEmail.mockResolvedValue(
      cuenta({ role: { type: rol } }),
    );

    await expect(
      rechazo(guard.canActivate(contextoCon(conToken(origen)))),
    ).resolves.toMatchObject({
      statusCode: 401,
      message: 'Usuario inexistente o sin un rol válido para esta aplicación',
      code: 'INVALID_CLIENT_SOURCE_ROLE',
    });
  });

  it('cuenta bloqueada: ACCOUNT_BLOCKED', async () => {
    usersService.findOneByEmail.mockResolvedValue(
      cuenta({ blocked: true, role: { type: RoleType.CUSTOMER } }),
    );

    await expect(
      rechazo(guard.canActivate(contextoCon(conToken('customer-app')))),
    ).resolves.toMatchObject({
      statusCode: 401,
      message: 'La cuenta está bloqueada. Comuníquese con la distribuidora.',
      code: 'ACCOUNT_BLOCKED',
    });
  });

  it('una cuenta bloqueada con el rol equivocado: gana el rol (no revela el bloqueo en otra app)', async () => {
    usersService.findOneByEmail.mockResolvedValue(
      cuenta({ blocked: true, role: { type: RoleType.CUSTOMER } }),
    );

    await expect(
      rechazo(guard.canActivate(contextoCon(conToken('panel-app')))),
    ).resolves.toMatchObject({ code: 'INVALID_CLIENT_SOURCE_ROLE' });
  });

  it('chofer sin distribuidora: DRIVER_WITHOUT_DISTRIBUTOR', async () => {
    usersService.findOneByEmail.mockResolvedValue(
      cuenta({ role: { type: RoleType.DELIVERY }, delivery: {} }),
    );

    await expect(
      rechazo(guard.canActivate(contextoCon(conToken('delivery-app')))),
    ).resolves.toMatchObject({
      statusCode: 401,
      message: 'El chofer no tiene una distribuidora asignada',
      code: 'DRIVER_WITHOUT_DISTRIBUTOR',
    });
  });

  it('admin sin distribuidora: ADMIN_WITHOUT_DISTRIBUTOR', async () => {
    usersService.findOneByEmail.mockResolvedValue(
      cuenta({ role: { type: RoleType.ADMIN }, admins: [] }),
    );

    await expect(
      rechazo(guard.canActivate(contextoCon(conToken('panel-app')))),
    ).resolves.toMatchObject({
      statusCode: 401,
      message: 'El admin no tiene una distribuidora asignada',
      code: 'ADMIN_WITHOUT_DISTRIBUTOR',
    });
  });

  it('cliente con un X-Distributor que no existe: INVALID_DISTRIBUTOR', async () => {
    usersService.findOneByEmail.mockResolvedValue(
      cuenta({ role: { type: RoleType.CUSTOMER } }),
    );

    await expect(
      rechazo(
        guard.canActivate(
          contextoCon(conToken('customer-app', { 'x-distributor': 'no-hay' })),
        ),
      ),
    ).resolves.toMatchObject({
      statusCode: 401,
      message: "Distribuidora 'no-hay' inválida o no disponible",
      code: 'INVALID_DISTRIBUTOR',
    });
  });

  it('una caída de la base al buscar el usuario no es un 401', async () => {
    usersService.findOneByEmail.mockRejectedValue(
      new Error('connection terminated'),
    );

    await expect(
      guard.canActivate(contextoCon(conToken('panel-app'))),
    ).rejects.toThrow('connection terminated');
  });
});

/**
 * El guard con la regla real de identidad (`IdentidadDeSesionService`): el
 * usuario se busca por el uid del token; el correo es el respaldo condicionado.
 */
describe('AuthGuard — identidad por firebase_uid', () => {
  const reflector = new Reflector();
  let authService: { decodeToken: jest.Mock };
  let usersService: {
    findOneByEmail: jest.Mock;
    findParaSesion: jest.Mock;
    vincularFirebaseUid: jest.Mock;
  };
  let guard: AuthGuard;
  let porUid: Record<string, User>;
  let porEmail: Record<string, User>;

  const admin = (datos: Partial<User>): User =>
    ({
      userId: 'u-admin',
      email: 'admin@splg.com',
      blocked: false,
      role: { type: RoleType.ADMIN },
      admins: [{ distributorId: 'dist-a' }],
      ...datos,
    }) as unknown as User;

  const request = () =>
    requestCon({
      authorization: 'Bearer token',
      'x-client-source': 'panel-app',
    });

  beforeEach(() => {
    porUid = {};
    porEmail = {};
    authService = { decodeToken: jest.fn() };
    usersService = {
      findOneByEmail: jest.fn(() => {
        throw new Error('el guard ya no busca por correo');
      }),
      findParaSesion: jest.fn(
        (criterio: { firebaseUid?: string; email?: string }) =>
          Promise.resolve(
            (criterio.firebaseUid !== undefined
              ? porUid[criterio.firebaseUid]
              : porEmail[criterio.email ?? '']) ?? null,
          ),
      ),
      vincularFirebaseUid: jest.fn().mockResolvedValue(true),
    };
    guard = new AuthGuard(
      reflector,
      authService as unknown as AuthService,
      usersService as unknown as UsersService,
      {} as unknown as DistributorService,
      soporteNoUsado(),
      new IdentidadDeSesionService(usersService as unknown as UsersService),
      vetosDe(),
      ingresosFallidosNoUsado(),
      controlDeSesionInerte(),
    );
  });

  it('con uid: entra el usuario del uid, con su distribuidora y el token en la request', async () => {
    porUid['uid-admin'] = admin({ firebaseUid: 'uid-admin' });
    const token = {
      uid: 'uid-admin',
      email: 'admin@splg.com',
      emailVerified: false,
      authTime: 1_800_000_000,
    };
    authService.decodeToken.mockResolvedValue(token);
    const req = request();

    await expect(guard.canActivate(contextoCon(req))).resolves.toBe(true);

    expect(req.user).toMatchObject({
      user_id: 'u-admin',
      email: 'admin@splg.com',
      role: RoleType.ADMIN,
      distributor_id: 'dist-a',
    });
    expect(req.distributorId).toBe('dist-a');
    expect(req.tokenDeAcceso).toBe(token);
    expect(usersService.findParaSesion).toHaveBeenCalledWith(
      { firebaseUid: 'uid-admin' },
      'completo',
    );
    expect(usersService.vincularFirebaseUid).not.toHaveBeenCalled();
  });

  it('el uid manda sobre el correo del token: con el correo de OTRA cuenta sigue siendo el del uid', async () => {
    porUid['uid-admin'] = admin({ firebaseUid: 'uid-admin' });
    porEmail['otro@splg.com'] = admin({
      userId: 'u-otro',
      email: 'otro@splg.com',
      firebaseUid: 'uid-otro',
      admins: [{ distributorId: 'dist-b' }] as never,
    });
    authService.decodeToken.mockResolvedValue({
      uid: 'uid-admin',
      email: 'otro@splg.com',
      emailVerified: true,
    });
    const req = request();

    await guard.canActivate(contextoCon(req));

    expect(req.user?.user_id).toBe('u-admin');
    expect(req.distributorId).toBe('dist-a');
  });

  it('sin uid en la base y correo verificado: se vincula y entra', async () => {
    porEmail['admin@splg.com'] = admin({ firebaseUid: undefined });
    authService.decodeToken.mockResolvedValue({
      uid: 'uid-nuevo',
      email: 'admin@splg.com',
      emailVerified: true,
    });
    const req = request();

    await expect(guard.canActivate(contextoCon(req))).resolves.toBe(true);

    expect(usersService.vincularFirebaseUid).toHaveBeenCalledWith(
      'u-admin',
      'uid-nuevo',
    );
    expect(req.distributorId).toBe('dist-a');
  });

  it('sin uid en la base y correo SIN verificar: 401 USER_NOT_FOUND, sin vincular', async () => {
    porEmail['admin@splg.com'] = admin({ firebaseUid: undefined });
    authService.decodeToken.mockResolvedValue({
      uid: 'uid-nuevo',
      email: 'admin@splg.com',
      emailVerified: false,
    });

    await expect(
      rechazo(guard.canActivate(contextoCon(request()))),
    ).resolves.toMatchObject({ statusCode: 401, code: 'USER_NOT_FOUND' });
    expect(usersService.vincularFirebaseUid).not.toHaveBeenCalled();
  });

  it('otra cuenta de Firebase con el correo de un usuario que ya tiene uid: 401, no se pisa', async () => {
    porEmail['admin@splg.com'] = admin({ firebaseUid: 'uid-admin' });
    authService.decodeToken.mockResolvedValue({
      uid: 'uid-impostor',
      email: 'admin@splg.com',
      emailVerified: true,
    });
    const req = request();

    await expect(
      rechazo(guard.canActivate(contextoCon(req))),
    ).resolves.toMatchObject({ statusCode: 401, code: 'USER_NOT_FOUND' });
    expect(usersService.vincularFirebaseUid).not.toHaveBeenCalled();
    expect(req.user).toBeUndefined();
  });

  it('@PublicIdentificable con un token que no es de nadie: queda anónima, sin token en la request', async () => {
    authService.decodeToken.mockResolvedValue({
      uid: 'uid-nadie',
      email: 'nadie@splg.com',
      emailVerified: true,
    });
    const req = request();

    await expect(
      guard.canActivate(contextoCon(req, ControladorPublicoIdentificable)),
    ).resolves.toBe(true);

    expect(req.user).toBeUndefined();
    expect(req.distributorId).toBeNull();
    expect(req.tokenDeAcceso).toBeUndefined();
  });
});

describe('AuthGuard — veto de un cliente por una distribuidora', () => {
  const reflector = new Reflector();
  const VETADA = '3f1c5a52-6a3e-4d6c-9a0e-2f7b6a1d9c11';
  const OTRA = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
  let authService: { decodeToken: jest.Mock };
  let usersService: { findOneByEmail: jest.Mock };
  let distributorService: {
    findBySlug: jest.Mock;
    findOne: jest.Mock;
    assertActive: jest.Mock;
    empresaPropiaVigente: jest.Mock;
  };
  let guard: AuthGuard;
  let estaVetado: jest.Mock;

  const cliente = {
    userId: 'cliente-1',
    email: 'cliente@splg.com',
    blocked: false,
    role: { type: RoleType.CUSTOMER },
  } as unknown as User;

  const headers = (distribuidora?: string): Record<string, string> => ({
    authorization: 'Bearer token-valido',
    'x-client-source': 'customer-app',
    ...(distribuidora ? { 'x-distributor': distribuidora } : {}),
  });

  beforeEach(() => {
    authService = {
      decodeToken: jest.fn().mockResolvedValue({ email: cliente.email }),
    };
    usersService = {
      findOneByEmail: jest.fn().mockResolvedValue(cliente),
    };
    distributorService = {
      findBySlug: jest.fn(),
      findOne: jest.fn((id: string) => Promise.resolve({ distributorId: id })),
      assertActive: jest.fn(),
      empresaPropiaVigente: jest.fn().mockResolvedValue(null),
    };
    // Vetado sólo en VETADA: el doble real recibe (usuario, empresa).
    estaVetado = jest.fn((userId: string, distribuidora: string) =>
      Promise.resolve(userId === 'cliente-1' && distribuidora === VETADA),
    );
    guard = new AuthGuard(
      reflector,
      authService as unknown as AuthService,
      usersService as unknown as UsersService,
      distributorService as unknown as DistributorService,
      soporteNoUsado(),
      identidadPorCorreo((email) =>
        (usersService.findOneByEmail as (e: string) => Promise<User>)(email),
      ),
      { estaVetado } as unknown as VetoDeClientesService,
      ingresosFallidosNoUsado(),
      controlDeSesionInerte(),
    );
  });

  it('403 CUSTOMER_VETOED_IN_DISTRIBUTOR en toda ruta de cliente con la empresa que lo vetó', async () => {
    const request = requestCon(headers(VETADA));
    await expect(guard.canActivate(contextoCon(request))).rejects.toMatchObject(
      {
        status: 403,
        response: { code: 'CUSTOMER_VETOED_IN_DISTRIBUTOR' },
      },
    );
    expect(request.user).toBeUndefined();
  });

  it('una ruta marcada @AdmiteClienteVetado (cancelar, reclamar) no corta al vetado con la empresa que lo vetó', async () => {
    class Cancelar {
      @AdmiteClienteVetado()
      metodo(): void {}
    }
    const request = requestCon(headers(VETADA));
    await expect(
      guard.canActivate(contextoCon(request, Cancelar)),
    ).resolves.toBe(true);
    expect(request.distributorId).toBe(VETADA);
    expect(estaVetado).not.toHaveBeenCalled();
  });

  it('con otra empresa opera normal', async () => {
    const request = requestCon(headers(OTRA));
    await expect(guard.canActivate(contextoCon(request))).resolves.toBe(true);
    expect(request.distributorId).toBe(OTRA);
  });

  it('sin X-Distributor el guard no decide empresa (catálogo y rutas sin empresa); el veto del pedido se controla donde se la decide, en los casos de uso', async () => {
    const request = requestCon(headers());
    await expect(guard.canActivate(contextoCon(request))).resolves.toBe(true);
    expect(estaVetado).not.toHaveBeenCalled();
  });

  it('una ruta @SinDistribuidora() ignora el header y por lo tanto el veto', async () => {
    const request = requestCon(headers(VETADA));
    await expect(
      guard.canActivate(contextoCon(request, ControladorMarcadoEnClase)),
    ).resolves.toBe(true);
    expect(estaVetado).not.toHaveBeenCalled();
  });

  it('el catálogo público con sesión: un vetado queda anónimo, no se rompe', async () => {
    const request = requestCon(headers(VETADA));
    await expect(
      guard.canActivate(contextoCon(request, ControladorPublicoIdentificable)),
    ).resolves.toBe(true);
    expect(request.user).toBeUndefined();
    expect(request.distributorId).toBeNull();
  });

  it('el personal de la empresa no pasa por el veto (su empresa sale de su perfil)', async () => {
    usersService.findOneByEmail.mockResolvedValue({
      userId: 'admin-1',
      email: 'admin@splg.com',
      blocked: false,
      role: { type: RoleType.ADMIN },
      admins: [{ distributorId: VETADA }],
    });
    const request = requestCon({
      ...headers(VETADA),
      'x-client-source': 'panel-app',
    });
    await expect(guard.canActivate(contextoCon(request))).resolves.toBe(true);
    expect(estaVetado).not.toHaveBeenCalled();
  });
});

class ControladorSoloIdentidad {
  @SoloIdentidadFirebase()
  metodo(): void {}
}

/** La marca se busca sólo en el método: en la clase no abre nada. */
@SoloIdentidadFirebase()
class ControladorSoloIdentidadEnClase {
  metodo(): void {}
}

describe('AuthGuard — @SoloIdentidadFirebase() verifica el token sin exigir la cuenta', () => {
  const reflector = new Reflector();
  let authService: { decodeToken: jest.Mock };
  let usersService: {
    findParaSesion: jest.Mock;
    vincularFirebaseUid: jest.Mock;
  };
  let guard: AuthGuard;
  let porUid: Record<string, User>;

  const token = {
    uid: 'uid-nuevo',
    email: 'ana@gmail.com',
    emailVerified: true,
    proveedor: 'google.com',
  };
  const request = (origen = 'customer-app') =>
    requestCon({ authorization: 'Bearer token', 'x-client-source': origen });

  beforeEach(() => {
    porUid = {};
    authService = { decodeToken: jest.fn().mockResolvedValue(token) };
    usersService = {
      findParaSesion: jest.fn(
        (criterio: { firebaseUid?: string; email?: string }) =>
          Promise.resolve(
            criterio.firebaseUid !== undefined
              ? (porUid[criterio.firebaseUid] ?? null)
              : null,
          ),
      ),
      vincularFirebaseUid: jest.fn().mockResolvedValue(true),
    };
    guard = new AuthGuard(
      reflector,
      authService as unknown as AuthService,
      usersService as unknown as UsersService,
      {} as unknown as DistributorService,
      soporteNoUsado(),
      new IdentidadDeSesionService(usersService as unknown as UsersService),
      vetosDe(),
      ingresosFallidosNoUsado(),
      controlDeSesionInerte(),
    );
  });

  it('sin cuenta: pasa, con el token en la request y sin usuario ni tenant', async () => {
    const req = request();
    await expect(
      guard.canActivate(contextoCon(req, ControladorSoloIdentidad)),
    ).resolves.toBe(true);
    expect(req.user).toBeUndefined();
    expect(req.distributorId).toBeNull();
    expect(req.tokenDeAcceso).toBe(token);
  });

  it('sin la marca en el método: 401 USER_NOT_FOUND como siempre', async () => {
    await expect(
      guard.canActivate(contextoCon(request())),
    ).rejects.toMatchObject({
      response: { code: 'USER_NOT_FOUND' },
    });
  });

  it('la marca en la clase no vale: 401 USER_NOT_FOUND', async () => {
    await expect(
      guard.canActivate(
        contextoCon(request(), ControladorSoloIdentidadEnClase),
      ),
    ).rejects.toMatchObject({ response: { code: 'USER_NOT_FOUND' } });
  });

  it('con cuenta: el mismo camino de siempre (rol, usuario y tenant)', async () => {
    porUid['uid-nuevo'] = {
      userId: 'u-1',
      email: 'ana@gmail.com',
      blocked: false,
      role: { type: RoleType.CUSTOMER },
    } as unknown as User;
    const req = request();
    await expect(
      guard.canActivate(contextoCon(req, ControladorSoloIdentidad)),
    ).resolves.toBe(true);
    expect(req.user).toMatchObject({ user_id: 'u-1', role: RoleType.CUSTOMER });
  });

  it('con cuenta de otro rol: sigue el 401 INVALID_CLIENT_SOURCE_ROLE', async () => {
    porUid['uid-nuevo'] = {
      userId: 'u-1',
      email: 'ana@gmail.com',
      blocked: false,
      role: { type: RoleType.ADMIN },
    } as unknown as User;
    await expect(
      guard.canActivate(contextoCon(request(), ControladorSoloIdentidad)),
    ).rejects.toMatchObject({
      response: { code: 'INVALID_CLIENT_SOURCE_ROLE' },
    });
  });

  it('un token sin correo se rechaza igual (TOKEN_INVALID)', async () => {
    authService.decodeToken.mockResolvedValue({ ...token, email: '' });
    await expect(
      guard.canActivate(contextoCon(request(), ControladorSoloIdentidad)),
    ).rejects.toMatchObject({ response: { code: 'TOKEN_INVALID' } });
  });
});

class ControladorDeIngreso {
  @SoloIdentidadFirebase()
  @AuditaIngresoFallido()
  metodo(): void {}
}

/**
 * `POST /v3/auth/session`: un rechazo con un token verificado queda como
 * «Ingreso fallido» y el 401 sale igual que siempre.
 */
describe('AuthGuard — ingreso fallido de la ruta de sesión', () => {
  const reflector = new Reflector();
  let authService: { decodeToken: jest.Mock };
  let usersService: { findOneByEmail: jest.Mock };
  let registrar: jest.Mock;
  let guard: AuthGuard;
  let cuenta: User | null;

  const headers = (origen = 'customer-app') => ({
    authorization: 'Bearer token',
    'x-client-source': origen,
  });
  const pedido = (origen?: string) =>
    ({
      headers: headers(origen),
      method: 'POST',
      url: '/v3/auth/session',
      ip: '10.0.0.9',
    }) as unknown as Request;
  const cliente = (datos: Partial<User> = {}) =>
    ({
      userId: 'u-1',
      email: 'ana@splg.com',
      blocked: false,
      role: { type: RoleType.CUSTOMER },
      ...datos,
    }) as unknown as User;

  beforeEach(() => {
    authService = { decodeToken: jest.fn() };
    usersService = { findOneByEmail: jest.fn() };
    registrar = jest.fn().mockResolvedValue(undefined);
    cuenta = cliente();
    authService.decodeToken.mockResolvedValue({
      email: 'ana@splg.com',
      uid: 'uid-1',
    });
    guard = new AuthGuard(
      reflector,
      authService as unknown as AuthService,
      usersService as unknown as UsersService,
      {} as unknown as DistributorService,
      soporteNoUsado(),
      identidadPorCorreo(() => cuenta),
      vetosDe(),
      { registrar } as unknown as IngresosFallidosService,
      controlDeSesionInerte(),
    );
  });

  const rechazar = (request: Request, Controller = ControladorDeIngreso) =>
    guard.canActivate(contextoCon(request, Controller));

  it('cuenta bloqueada: asienta ACCOUNT_BLOCKED con el correo del token, el origen y la IP, y el 401 sale igual', async () => {
    cuenta = cliente({ blocked: true });
    await expect(rechazar(pedido())).rejects.toMatchObject({
      status: 401,
      response: expect.objectContaining({
        code: 'ACCOUNT_BLOCKED',
      }) as unknown,
    });
    expect(registrar).toHaveBeenCalledTimes(1);
    expect(registrar).toHaveBeenCalledWith({
      email: 'ana@splg.com',
      code: 'ACCOUNT_BLOCKED',
      origen: 'customer-app',
      ip: '10.0.0.9',
    });
  });

  it('rol que no es de la aplicación: INVALID_CLIENT_SOURCE_ROLE', async () => {
    await expect(rechazar(pedido('panel-app'))).rejects.toMatchObject({
      status: 401,
    });
    expect(registrar).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'INVALID_CLIENT_SOURCE_ROLE' }),
    );
  });

  it('cuenta sin rol: USER_WITHOUT_ROLE (el texto del 401 no cambia)', async () => {
    cuenta = cliente({ role: undefined });
    await expect(rechazar(pedido())).rejects.toThrow(
      'Usuario inexistente o sin un rol válido para esta aplicación',
    );
    expect(registrar).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'USER_WITHOUT_ROLE' }),
    );
  });

  it('personal sin distribuidora: ADMIN_WITHOUT_DISTRIBUTOR', async () => {
    cuenta = cliente({
      role: { type: RoleType.ADMIN },
      admins: [],
    } as unknown as Partial<User>);
    await expect(rechazar(pedido('panel-app'))).rejects.toMatchObject({
      status: 401,
    });
    expect(registrar).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'ADMIN_WITHOUT_DISTRIBUTOR' }),
    );
  });

  it('sin cuenta en la base la request sigue: lo asienta el controlador, no el guard', async () => {
    cuenta = null;
    await expect(rechazar(pedido())).resolves.toBe(true);
    expect(registrar).not.toHaveBeenCalled();
  });

  it('un ingreso correcto no asienta nada', async () => {
    await expect(rechazar(pedido())).resolves.toBe(true);
    expect(registrar).not.toHaveBeenCalled();
  });

  it('un token que Firebase rechaza no se asienta: no hay a quién atribuirlo', async () => {
    authService.decodeToken.mockRejectedValue(
      new UnauthorizedException('El token venció'),
    );
    await expect(rechazar(pedido())).rejects.toThrow('El token venció');
    expect(registrar).not.toHaveBeenCalled();
  });

  it('un token sin correo tampoco', async () => {
    authService.decodeToken.mockResolvedValue({});
    await expect(rechazar(pedido())).rejects.toMatchObject({ status: 401 });
    expect(registrar).not.toHaveBeenCalled();
  });

  it('sin X-Client-Source (o inválido) y con un token que identifica a alguien: asienta MISSING_CLIENT_SOURCE sin el encabezado crudo y el 401 sale igual', async () => {
    const request = {
      headers: { authorization: 'Bearer token', 'x-client-source': 'hackeado' },
      method: 'POST',
      url: '/v3/auth/session',
      ip: '10.0.0.9',
    } as unknown as Request;
    await expect(rechazar(request)).rejects.toMatchObject({
      status: 401,
      response: expect.objectContaining({
        code: 'MISSING_CLIENT_SOURCE',
      }) as unknown,
    });
    expect(registrar).toHaveBeenCalledWith({
      email: 'ana@splg.com',
      code: 'MISSING_CLIENT_SOURCE',
      origen: null,
      ip: '10.0.0.9',
    });
    expect(JSON.stringify(registrar.mock.calls)).not.toContain('hackeado');
  });

  it('sin X-Client-Source y con un token que Firebase rechaza: el mismo 401 y no se asienta', async () => {
    authService.decodeToken.mockRejectedValue(new Error('token malo'));
    const request = {
      headers: { authorization: 'Bearer token' },
      method: 'POST',
      url: '/v3/auth/session',
    } as unknown as Request;
    await expect(rechazar(request)).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'MISSING_CLIENT_SOURCE',
      }) as unknown,
    });
    expect(registrar).not.toHaveBeenCalled();
  });

  it('en otra ruta, sin X-Client-Source, ni se verifica el token', async () => {
    const request = {
      headers: { authorization: 'Bearer token' },
      method: 'GET',
      url: '/x',
    } as unknown as Request;
    await expect(rechazar(request, ControladorSinMarca)).rejects.toMatchObject({
      status: 401,
    });
    expect(authService.decodeToken).not.toHaveBeenCalled();
    expect(registrar).not.toHaveBeenCalled();
  });

  it('sin token no se asienta (no hay a quién atribuirlo)', async () => {
    const sinToken = {
      headers: { 'x-client-source': 'customer-app' },
      method: 'POST',
      url: '/v3/auth/session',
    } as unknown as Request;
    await expect(rechazar(sinToken)).rejects.toMatchObject({ status: 401 });
    const sinNada = {
      headers: {},
      method: 'POST',
      url: '/v3/auth/session',
    } as unknown as Request;
    await expect(rechazar(sinNada)).rejects.toMatchObject({ status: 401 });
    expect(registrar).not.toHaveBeenCalled();
  });

  it('otra ruta (sin la marca) no asienta ingresos fallidos', async () => {
    cuenta = cliente({ blocked: true });
    await expect(rechazar(pedido(), ControladorSinMarca)).rejects.toMatchObject(
      { status: 401 },
    );
    expect(registrar).not.toHaveBeenCalled();
  });

  it('una falla de infraestructura no se asienta y se propaga tal cual', async () => {
    const caida = new Error('base caída');
    guard = new AuthGuard(
      reflector,
      authService as unknown as AuthService,
      usersService as unknown as UsersService,
      {} as unknown as DistributorService,
      soporteNoUsado(),
      {
        resolver: jest.fn().mockRejectedValue(caida),
      } as unknown as IdentidadDeSesionService,
      vetosDe(),
      { registrar } as unknown as IngresosFallidosService,
      controlDeSesionInerte(),
    );
    await expect(rechazar(pedido())).rejects.toBe(caida);
    expect(registrar).not.toHaveBeenCalled();
  });
});

class ControladorSinControlDeSesion {
  @SinControlDeSesion()
  metodo(): void {}
}

/**
 * Sesión única en el guard: dónde se controla y qué pasa si el servicio no
 * está (sólo en los módulos de prueba que arman el guard sin él).
 */
describe('AuthGuard — sesión única (X-Session-Id)', () => {
  const reflector = new Reflector();
  const ID = '6f1c5a52-6a3e-4d6c-9a0e-2f7b6a1d9c11';
  const admin = {
    userId: 'u-admin',
    email: 'admin@splg.com',
    blocked: false,
    role: { type: RoleType.ADMIN },
    admins: [{ distributorId: 'dist-1' }],
  } as unknown as User;
  let control: { verificar: jest.Mock };

  const armar = () =>
    new AuthGuard(
      reflector,
      {
        decodeToken: jest
          .fn()
          .mockResolvedValue({ email: admin.email, sub: 'u1' }),
      } as unknown as AuthService,
      {} as UsersService,
      {} as DistributorService,
      soporteNoUsado(),
      identidadPorCorreo(() => Promise.resolve(admin)),
      vetosDe(),
      ingresosFallidosNoUsado(),
      control as unknown as ControlDeSesionService,
    );

  const pedido = (sesion?: string) =>
    requestCon({
      authorization: 'Bearer t',
      'x-client-source': 'panel-app',
      ...(sesion === undefined ? {} : { 'x-session-id': sesion }),
    });

  beforeEach(() => {
    control = { verificar: jest.fn().mockResolvedValue(undefined) };
  });

  it('verifica el encabezado con la cuenta y la aplicación de la request', async () => {
    await armar().canActivate(contextoCon(pedido(ID)));
    expect(control.verificar).toHaveBeenCalledWith(ID, 'u-admin', 'panel-app');
  });

  it('sin el encabezado igual le pregunta al control (que decide si se exige)', async () => {
    await armar().canActivate(contextoCon(pedido()));
    expect(control.verificar).toHaveBeenCalledWith(
      undefined,
      'u-admin',
      'panel-app',
    );
  });

  it('el rechazo del control corta la request', async () => {
    control.verificar.mockRejectedValue(new UnauthorizedException('no'));
    await expect(
      armar().canActivate(contextoCon(pedido(ID))),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('@SinControlDeSesion() y @SoloIdentidadFirebase() no lo miran', async () => {
    const guard = armar();
    await guard.canActivate(
      contextoCon(pedido(ID), ControladorSinControlDeSesion),
    );
    await guard.canActivate(contextoCon(pedido(ID), ControladorSoloIdentidad));
    expect(control.verificar).not.toHaveBeenCalled();
  });

  it('las públicas identificables no lo miran', async () => {
    const request = pedido(ID);
    await armar().canActivate(
      contextoCon(request, ControladorPublicoIdentificable),
    );
    expect(control.verificar).not.toHaveBeenCalled();
    expect(request.user?.user_id).toBe('u-admin');
  });

  it('AuthModule registra y exporta el control (lo inyectan el guard global y los sockets)', () => {
    const providers = Reflect.getMetadata('providers', AuthModule) as unknown[];
    const exports = Reflect.getMetadata('exports', AuthModule) as unknown[];
    expect(providers).toContain(ControlDeSesionService);
    expect(exports).toContain(ControlDeSesionService);
  });
});
