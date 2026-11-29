import { SocketIdentityService } from './socket-identity.service';
import { SocketDeSplg, tokenDelHandshake } from './socket-data';
import { User } from '../users/entities/user.entity';
import { identidadPorCorreo } from '../auth/testing/identidad-por-correo';
import { AuthService } from '../auth/auth.service';
import { UnauthorizedException } from '@nestjs/common';
import { IdentidadDeSesionService } from '../auth/identidad/identidad-de-sesion.service';
import { UsersService } from '../users/users.service';
import type { AccesoDeLaEmpresa } from '../platform/access/acceso-de-la-empresa.service';
import type { ControlDeSesionService } from '../auth/sesion/control-de-sesion.service';
import { salaDeSesion, sesionDelHandshake } from './socket-data';

/**
 * La identidad de un socket sale del token y de la base, nunca de lo que el
 * cliente manda en el mensaje: es lo que impide meterse en la sala de otro.
 */
describe('SocketIdentityService', () => {
  let service: SocketIdentityService;
  let users: { findOneWithRoleByEmail: jest.Mock };
  let auth: { decodeToken: jest.Mock };
  let acceso: { vigente: jest.Mock };
  let sesiones: { evaluar: jest.Mock };

  const socket = (
    auth: Record<string, unknown> = {},
    authorization?: string,
    headers: Record<string, string> = {},
  ): SocketDeSplg =>
    ({
      handshake: {
        auth,
        headers: { ...(authorization ? { authorization } : {}), ...headers },
      },
      data: {},
      emit: jest.fn(),
      join: jest.fn(),
    }) as unknown as SocketDeSplg;

  beforeEach(() => {
    users = { findOneWithRoleByEmail: jest.fn() };
    auth = { decodeToken: jest.fn() };
    acceso = { vigente: jest.fn().mockResolvedValue({ nivel: 'full' }) };
    sesiones = { evaluar: jest.fn().mockResolvedValue(null) };
    service = new SocketIdentityService(
      auth as unknown as AuthService,
      identidadPorCorreo((email) =>
        (users.findOneWithRoleByEmail as (e: string) => Promise<User>)(email),
      ),
      acceso as unknown as AccesoDeLaEmpresa,
      sesiones as unknown as ControlDeSesionService,
    );
  });

  describe('sesión única', () => {
    /** El `join` del socket de prueba (un mock). */
    const unido = (s: SocketDeSplg) =>
      (s as unknown as { join: jest.Mock }).join;
    const ID = '6f1c5a52-6a3e-4d6c-9a0e-2f7b6a1d9c11';
    const admin = {
      userId: 'u1',
      blocked: false,
      role: { type: 'admin' },
      admins: [{ distributorId: 'dist-1' }],
    };

    beforeEach(() => {
      auth.decodeToken.mockResolvedValue({ email: 'ana@splg.com' });
      users.findOneWithRoleByEmail.mockResolvedValue(admin);
    });

    it('toma la sesión de auth.sessionId o del encabezado X-Session-Id', () => {
      expect(sesionDelHandshake(socket({ sessionId: ID }))).toBe(ID);
      expect(
        sesionDelHandshake(socket({}, undefined, { 'x-session-id': ID })),
      ).toBe(ID);
      expect(sesionDelHandshake(socket({ sessionId: '' }))).toBeUndefined();
      expect(sesionDelHandshake(socket())).toBeUndefined();
    });

    it.each([
      ['admin', 'panel-app'],
      ['super_admin', 'panel-app'],
      ['customer', 'customer-app'],
      ['delivery', 'delivery-app'],
    ])(
      'el %s se valida con la aplicación de su rol (%s)',
      async (rol, aplicacion) => {
        users.findOneWithRoleByEmail.mockResolvedValue({
          ...admin,
          role: { type: rol },
          delivery: { distributorId: 'dist-1' },
        });
        await service.identificar(socket({ token: 't', sessionId: ID }));
        expect(sesiones.evaluar).toHaveBeenCalledWith(ID, 'u1', aplicacion);
      },
    );

    it('con la sesión válida queda en su sala y en la identidad', async () => {
      const s = socket({ token: 't', sessionId: ID.toUpperCase() });
      const identidad = await service.identificar(s);
      expect(identidad?.sessionId).toBe(ID);
      expect(unido(s)).toHaveBeenCalledWith(salaDeSesion(ID));
    });

    it('sin sesión (y sin exigencia) entra como siempre, sin sala de sesión', async () => {
      const s = socket({ token: 't' });
      const identidad = await service.identificar(s);
      expect(identidad?.sessionId).toBeNull();
      expect(sesiones.evaluar).toHaveBeenCalledWith(
        undefined,
        'u1',
        'panel-app',
      );
      expect(unido(s)).not.toHaveBeenCalled();
    });

    it.each([
      ['SESSION_REPLACED'],
      ['SESSION_CLOSED'],
      ['SESSION_INVALID'],
      ['SESSION_REQUIRED'],
    ])(
      'rechazada (%s): avisa el código, no guarda identidad ni entra a la sala',
      async (code) => {
        sesiones.evaluar.mockResolvedValue(code);
        const s = socket({ token: 't', sessionId: ID });
        await expect(service.identificar(s)).resolves.toBeNull();
        expect((s as unknown as { emit: jest.Mock }).emit).toHaveBeenCalledWith(
          'server:auth-rejected',
          {
            code,
            message: expect.any(String) as string,
          },
        );
        expect(s.data.identidad).toBeUndefined();
        expect(unido(s)).not.toHaveBeenCalled();
        expect(acceso.vigente).not.toHaveBeenCalled();
      },
    );

    it('un usuario sin rol no se valida acá (lo rechaza el gateway por rol)', async () => {
      users.findOneWithRoleByEmail.mockResolvedValue({
        ...admin,
        role: undefined,
      });
      await service.identificar(socket({ token: 't', sessionId: ID }));
      expect(sesiones.evaluar).not.toHaveBeenCalled();
    });
  });

  it('toma el token de auth.token o de la cabecera Authorization', () => {
    expect(tokenDelHandshake(socket({ token: 'a' }))).toBe('a');
    expect(tokenDelHandshake(socket({}, 'Bearer b'))).toBe('b');
    expect(tokenDelHandshake(socket())).toBeNull();
  });

  it('sin token no hay identidad', async () => {
    await expect(service.identificar(socket())).resolves.toBeNull();
    expect(auth.decodeToken).not.toHaveBeenCalled();
  });

  it('con token inválido no hay identidad', async () => {
    auth.decodeToken.mockRejectedValue(new Error('vencido'));
    await expect(
      service.identificar(socket({ token: 't' })),
    ).resolves.toBeNull();
  });

  describe('empresa suspendida (COMPANY_SUSPENDED)', () => {
    const personal = (role: string) => ({
      userId: 'u1',
      blocked: false,
      role: { type: role },
      admins: [{ distributorId: 'dist-1' }],
      delivery: { distributorId: 'dist-1' },
    });

    it.each([['admin'], ['delivery']])(
      'el %s de una empresa bloqueada no entra: avisa el código y no guarda identidad',
      async (role) => {
        auth.decodeToken.mockResolvedValue({ email: 'ana@splg.com' });
        users.findOneWithRoleByEmail.mockResolvedValue(personal(role));
        acceso.vigente.mockResolvedValue({ nivel: 'blocked' });
        const s = socket({ token: 't' });
        await expect(service.identificar(s)).resolves.toBeNull();
        expect(acceso.vigente).toHaveBeenCalledWith('dist-1');
        const [evento, cuerpo] = (s.emit as unknown as jest.Mock).mock
          .calls[0] as [string, { code: string }];
        expect(evento).toBe('server:auth-rejected');
        expect(cuerpo.code).toBe('COMPANY_SUSPENDED');
        expect(s.data.identidad).toBeUndefined();
      },
    );

    it('el personal de una empresa que opera entra igual que siempre', async () => {
      auth.decodeToken.mockResolvedValue({ email: 'ana@splg.com' });
      users.findOneWithRoleByEmail.mockResolvedValue(personal('admin'));
      await expect(
        service.identificar(socket({ token: 't' })),
      ).resolves.toMatchObject({ distributorId: 'dist-1' });
    });

    it('cliente y super admin (sin empresa en el socket) ni consultan el acceso', async () => {
      auth.decodeToken.mockResolvedValue({ email: 'ana@splg.com' });
      for (const role of ['customer', 'super_admin']) {
        users.findOneWithRoleByEmail.mockResolvedValue(personal(role));
        await expect(
          service.identificar(socket({ token: 't' })),
        ).resolves.toMatchObject({ distributorId: null });
      }
      expect(acceso.vigente).not.toHaveBeenCalled();
    });
  });

  it('guarda cuándo vence el token, en milisegundos', async () => {
    auth.decodeToken.mockResolvedValue({
      email: 'ana@splg.com',
      exp: 1_800_000,
    });
    users.findOneWithRoleByEmail.mockResolvedValue({
      userId: 'u1',
      blocked: false,
      role: { type: 'customer' },
    });
    const identidad = await service.identificar(socket({ token: 't' }));
    expect(identidad?.expiraEn).toBe(1_800_000_000);
  });

  it('un usuario bloqueado no entra', async () => {
    auth.decodeToken.mockResolvedValue({ email: 'ana@splg.com' });
    users.findOneWithRoleByEmail.mockResolvedValue({
      userId: 'u1',
      blocked: true,
    });
    await expect(
      service.identificar(socket({ token: 't' })),
    ).resolves.toBeNull();
  });

  it('resuelve la identidad real y la guarda en socket.data', async () => {
    auth.decodeToken.mockResolvedValue({ email: 'ana@splg.com' });
    users.findOneWithRoleByEmail.mockResolvedValue({
      userId: 'u1',
      blocked: false,
      role: { type: 'customer' },
    });
    const s = socket({ token: 't' });

    const identidad = await service.identificar(s);

    expect(identidad).toEqual({
      userId: 'u1',
      email: 'ana@splg.com',
      role: 'customer',
      distributorId: null,
      expiraEn: null,
      sessionId: null,
    });
    expect(s.data.identidad).toEqual(identidad);
  });

  it('resuelve la distribuidora del admin desde su perfil (admins[0])', async () => {
    auth.decodeToken.mockResolvedValue({ email: 'admin@splg.com' });
    users.findOneWithRoleByEmail.mockResolvedValue({
      userId: 'u2',
      blocked: false,
      role: { type: 'admin' },
      admins: [{ distributorId: 'dist-1' }],
    });

    const identidad = await service.identificar(socket({ token: 't' }));

    expect(identidad?.distributorId).toBe('dist-1');
  });

  it('resuelve la distribuidora del chofer desde su perfil delivery', async () => {
    auth.decodeToken.mockResolvedValue({ email: 'chofer@splg.com' });
    users.findOneWithRoleByEmail.mockResolvedValue({
      userId: 'u3',
      blocked: false,
      role: { type: 'delivery' },
      delivery: { distributorId: 'dist-2' },
    });

    const identidad = await service.identificar(socket({ token: 't' }));

    expect(identidad?.distributorId).toBe('dist-2');
  });

  it('el super_admin no tiene una sola distribuidora (null)', async () => {
    auth.decodeToken.mockResolvedValue({ email: 'super@splg.com' });
    users.findOneWithRoleByEmail.mockResolvedValue({
      userId: 'u4',
      blocked: false,
      role: { type: 'super_admin' },
    });

    const identidad = await service.identificar(socket({ token: 't' }));

    expect(identidad?.distributorId).toBeNull();
  });

  it('obtener no vuelve a consultar la base si ya está resuelta', async () => {
    const s = socket({ token: 't' });
    s.data.identidad = {
      userId: 'u1',
      email: 'a',
      role: 'customer' as never,
      distributorId: null,
      expiraEn: null,
      sessionId: null,
    };
    await service.obtener(s);
    expect(auth.decodeToken).not.toHaveBeenCalled();
  });
  describe('avisa por qué rechaza (server:auth-rejected)', () => {
    const aviso = (s: SocketDeSplg) =>
      (s.emit as unknown as jest.Mock).mock.calls[0] as
        | [string, { code: string; message: string }]
        | undefined;

    it('sin token: MISSING_TOKEN', async () => {
      const s = socket();
      await service.identificar(s);
      expect(aviso(s)).toEqual([
        'server:auth-rejected',
        { code: 'MISSING_TOKEN', message: 'Falta el token de acceso' },
      ]);
    });

    it('token vencido: el authCode y el texto del 401 de la API', async () => {
      auth.decodeToken.mockRejectedValue(
        new UnauthorizedException({
          statusCode: 401,
          message: 'El token venció: volvé a iniciar sesión',
          code: 'auth/id-token-expired',
          authCode: 'TOKEN_EXPIRED',
        }),
      );
      const s = socket({ token: 't' });
      await service.identificar(s);
      expect(aviso(s)).toEqual([
        'server:auth-rejected',
        {
          code: 'TOKEN_EXPIRED',
          message: 'El token venció: volvé a iniciar sesión',
        },
      ]);
    });

    it('cualquier otra falla del token: TOKEN_INVALID', async () => {
      auth.decodeToken.mockRejectedValue(new Error('basura'));
      const s = socket({ token: 't' });
      await service.identificar(s);
      expect(aviso(s)?.[1].code).toBe('TOKEN_INVALID');
    });

    it('token sin correo: TOKEN_INVALID', async () => {
      auth.decodeToken.mockResolvedValue({ email: '' });
      const s = socket({ token: 't' });
      await expect(service.identificar(s)).resolves.toBeNull();
      expect(aviso(s)?.[1].code).toBe('TOKEN_INVALID');
    });

    it('token válido sin usuario: USER_NOT_FOUND', async () => {
      auth.decodeToken.mockResolvedValue({ email: 'nadie@splg.com' });
      users.findOneWithRoleByEmail.mockResolvedValue(null);
      const s = socket({ token: 't' });
      await expect(service.identificar(s)).resolves.toBeNull();
      expect(aviso(s)?.[1].code).toBe('USER_NOT_FOUND');
    });

    it('usuario bloqueado: ACCOUNT_BLOCKED', async () => {
      auth.decodeToken.mockResolvedValue({ email: 'ana@splg.com' });
      users.findOneWithRoleByEmail.mockResolvedValue({
        userId: 'u1',
        blocked: true,
      });
      const s = socket({ token: 't' });
      await service.identificar(s);
      expect(aviso(s)).toEqual([
        'server:auth-rejected',
        {
          code: 'ACCOUNT_BLOCKED',
          message:
            'La cuenta está bloqueada. Comuníquese con la distribuidora.',
        },
      ]);
    });

    it('una conexión aceptada no recibe ningún aviso', async () => {
      auth.decodeToken.mockResolvedValue({ email: 'ana@splg.com' });
      users.findOneWithRoleByEmail.mockResolvedValue({
        userId: 'u1',
        blocked: false,
        role: { type: 'customer' },
      });
      const s = socket({ token: 't' });
      await service.identificar(s);
      expect(aviso(s)).toBeUndefined();
    });
  });

  describe('identidad por firebase_uid (la regla real)', () => {
    let reales: { findParaSesion: jest.Mock; vincularFirebaseUid: jest.Mock };

    beforeEach(() => {
      reales = {
        findParaSesion: jest.fn().mockResolvedValue(null),
        vincularFirebaseUid: jest.fn().mockResolvedValue(true),
      };
      service = new SocketIdentityService(
        auth as unknown as AuthService,
        new IdentidadDeSesionService(reales as unknown as UsersService),
        acceso as unknown as AccesoDeLaEmpresa,
        sesiones as unknown as ControlDeSesionService,
      );
    });

    it('busca por el uid del token, con el perfil liviano, y usa el correo de la base', async () => {
      auth.decodeToken.mockResolvedValue({
        uid: 'uid-1',
        email: 'viejo@splg.com',
        emailVerified: false,
      });
      reales.findParaSesion.mockResolvedValue({
        userId: 'u1',
        email: 'ana@splg.com',
        blocked: false,
        role: { type: 'admin' },
        admins: [{ distributorId: 'dist-1' }],
      });

      const identidad = await service.identificar(socket({ token: 't' }));

      expect(reales.findParaSesion).toHaveBeenCalledWith(
        { firebaseUid: 'uid-1' },
        'liviano',
      );
      expect(identidad).toMatchObject({
        userId: 'u1',
        email: 'ana@splg.com',
        distributorId: 'dist-1',
      });
    });

    it('sin uid en la base y correo sin verificar: no entra ni se vincula', async () => {
      auth.decodeToken.mockResolvedValue({
        uid: 'uid-1',
        email: 'ana@splg.com',
        emailVerified: false,
      });

      await expect(
        service.identificar(socket({ token: 't' })),
      ).resolves.toBeNull();
      expect(reales.vincularFirebaseUid).not.toHaveBeenCalled();
    });
  });
});
