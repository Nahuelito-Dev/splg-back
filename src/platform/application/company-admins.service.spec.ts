import { ConflictException, HttpException } from '@nestjs/common';
import { AuditoriaDeDatos } from '../../audit/data/auditoria-de-datos';
import {
  CompanyAdminsService,
  ESPERA_ENTRE_ACCESOS_SEGUNDOS,
} from './company-admins.service';

const EMPRESA = '11111111-1111-4111-8111-111111111111';
const CUENTA = '22222222-2222-4222-8222-222222222222';
const MOTIVO = 'Lo pidió la empresa';
const ALTA = { fullName: 'Ana Pérez', email: 'ana@gas.test', reason: MOTIVO };

interface Opciones {
  empresa?: boolean;
  admin?: { blocked?: boolean; email?: string | null } | null;
  falta?: number | null;
}

function armar({ empresa = true, admin = {}, falta = null }: Opciones = {}) {
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>((sql) => {
    if (sql.includes('FROM "distributor"')) {
      return Promise.resolve(
        empresa ? [{ name: 'Gas del Sur', slug: 'gas-del-sur' }] : [],
      );
    }
    if (sql.includes('FROM "admin"')) {
      return Promise.resolve(
        admin
          ? [
              {
                user_id: CUENTA,
                full_name: 'Ana Pérez',
                email: 'ana@gas.test',
                blocked: false,
                ...admin,
              },
            ]
          : [],
      );
    }
    if (sql.includes('FROM "email_outbox"'))
      return Promise.resolve([{ falta }]);
    return Promise.resolve([]);
  });
  const manager = { query };
  const dataSource = {
    manager,
    transaction: jest.fn((fn: (m: typeof manager) => Promise<unknown>) =>
      fn(manager),
    ),
  };
  const firebase = {
    createUser: jest.fn().mockResolvedValue({ uid: 'uid-nuevo' }),
    deleteUserSafe: jest.fn().mockResolvedValue(undefined),
  };
  const users = {
    checkUserExists: jest
      .fn()
      .mockResolvedValue({ email: false, phoneNumber: false }),
    crearEnTransaccion: jest.fn().mockResolvedValue({ userId: CUENTA }),
    toggleBlockUser: jest.fn(
      async (
        _id: string,
        _b: boolean,
        autorizar?: (m: unknown) => Promise<void>,
      ) => {
        await autorizar?.(manager);
      },
    ),
  };
  const admins = { crearPerfil: jest.fn().mockResolvedValue(undefined) };
  const employees = {
    crearParaUsuario: jest.fn().mockResolvedValue(undefined),
  };
  const roles = {
    findByType: jest.fn().mockResolvedValue({ roleId: 'rol-1' }),
  };
  const topes = { asegurarLugar: jest.fn().mockResolvedValue(undefined) };
  const correos = {
    encolarAccesoDeAdministrador: jest.fn().mockResolvedValue(undefined),
  };
  const eventos = { emit: jest.fn().mockReturnValue(true) };
  const config = { get: jest.fn().mockReturnValue({ name: 'OrixTech' }) };
  const service = new CompanyAdminsService(
    dataSource as never,
    firebase as never,
    users as never,
    admins as never,
    employees as never,
    roles as never,
    topes as never,
    correos as never,
    eventos as never,
    config as never,
  );
  return { service, query, firebase, users, roles, topes, correos, eventos };
}

async function codigo(p: Promise<unknown>): Promise<[number, string]> {
  try {
    await p;
  } catch (e) {
    if (!(e instanceof HttpException)) throw e;
    return [e.getStatus(), (e.getResponse() as { code: string }).code];
  }
  throw new Error('No falló');
}

describe('CompanyAdminsService', () => {
  let auditoria: jest.SpyInstance;
  beforeEach(() => {
    auditoria = jest
      .spyOn(AuditoriaDeDatos, 'registrar')
      .mockResolvedValue(undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  describe('alta', () => {
    it('crea la cuenta sin contraseña, encola el acceso, audita y avisa a la empresa', async () => {
      const { service, firebase, correos, eventos, topes } = armar();
      await expect(service.crear(EMPRESA, ALTA)).resolves.toEqual({
        userId: CUENTA,
        name: 'Ana Pérez',
        email: 'ana@gas.test',
        pendingAccess: true,
      });
      expect(firebase.createUser).toHaveBeenCalledWith({
        email: 'ana@gas.test',
        displayName: 'Ana Pérez',
      });
      expect(topes.asegurarLugar).toHaveBeenCalled();
      expect(correos.encolarAccesoDeAdministrador).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          to: 'ana@gas.test',
          companyName: 'Gas del Sur',
          recipientUserId: CUENTA,
        }),
      );
      const [, registro] = auditoria.mock.calls[0] as [unknown, object];
      expect(registro).toMatchObject({
        entity: 'CompanyAdmin',
        recordId: CUENTA,
        distributorId: EMPRESA,
      });
      expect(JSON.stringify(registro)).toContain(MOTIVO);
      expect(JSON.stringify(registro)).not.toContain('ana@gas.test');
      expect(eventos.emit).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          distributorId: EMPRESA,
          kind: 'platform_admin_change',
          title: 'OrixTech dio de alta a un administrador',
          body: `Administrador: Ana Pérez. Motivo: ${MOTIVO}`,
        }),
      );
    });

    it('404 si la empresa no existe: no toca el servicio de cuentas', async () => {
      const { service, firebase } = armar({ empresa: false });
      expect(await codigo(service.crear(EMPRESA, ALTA))).toEqual([
        404,
        'COMPANY_NOT_FOUND',
      ]);
      expect(firebase.createUser).not.toHaveBeenCalled();
    });

    it.each([
      [{ email: true, phoneNumber: false }, 'EMAIL_ALREADY_REGISTERED'],
      [{ email: false, phoneNumber: true }, 'PHONE_ALREADY_REGISTERED'],
    ])('409 si ya hay una cuenta (%o)', async (existe, esperado) => {
      const { service, users, firebase } = armar();
      users.checkUserExists.mockResolvedValue(existe);
      expect(await codigo(service.crear(EMPRESA, ALTA))).toEqual([
        409,
        esperado,
      ]);
      expect(firebase.createUser).not.toHaveBeenCalled();
    });

    it.each([
      ['auth/email-already-exists', 409, 'EMAIL_ALREADY_REGISTERED'],
      ['auth/internal-error', 503, 'FIREBASE_UNAVAILABLE'],
    ])('%s del servicio de cuentas es %i', async (code, estado, esperado) => {
      const { service, firebase } = armar();
      firebase.createUser.mockRejectedValue(
        Object.assign(new Error('x'), { code }),
      );
      expect(await codigo(service.crear(EMPRESA, ALTA))).toEqual([
        estado,
        esperado,
      ]);
      // La cuenta de otro con ese correo no se borra nunca.
      expect(firebase.deleteUserSafe).not.toHaveBeenCalled();
    });

    it('si la base falla, borra la cuenta por el uid de esta llamada y no avisa', async () => {
      const { service, topes, firebase, eventos } = armar();
      const tope = new ConflictException('Tope del plan');
      topes.asegurarLugar.mockRejectedValue(tope);
      await expect(service.crear(EMPRESA, ALTA)).rejects.toBe(tope);
      expect(firebase.deleteUserSafe).toHaveBeenCalledWith(
        'uid-nuevo',
        expect.anything(),
      );
      expect(eventos.emit).not.toHaveBeenCalled();
    });

    it('500 si falta el rol de administrador, sin crear la cuenta', async () => {
      const { service, roles, firebase } = armar();
      roles.findByType.mockResolvedValue(null);
      await expect(service.crear(EMPRESA, ALTA)).rejects.toMatchObject({
        status: 500,
      });
      expect(firebase.createUser).not.toHaveBeenCalled();
    });

    it('un correo que el servicio de cuentas no acepta es 400', async () => {
      const { service, firebase } = armar();
      firebase.createUser.mockRejectedValue({ code: 'auth/invalid-email' });
      await expect(service.crear(EMPRESA, ALTA)).rejects.toMatchObject({
        status: 400,
      });
    });

    it('un error que no es de la base sube como vino', async () => {
      const { service, users, firebase } = armar();
      users.crearEnTransaccion.mockRejectedValue('corte');
      await expect(service.crear(EMPRESA, ALTA)).rejects.toBe('corte');
      expect(firebase.deleteUserSafe).toHaveBeenCalledTimes(1);
    });

    it('una carrera que no se puede releer responde el 409 del correo', async () => {
      const { service, users } = armar();
      users.crearEnTransaccion.mockRejectedValue({
        code: '23505',
        table: 'user',
      });
      users.checkUserExists
        .mockResolvedValueOnce({ email: false, phoneNumber: false })
        .mockRejectedValueOnce(new Error('sin base'));
      expect(await codigo(service.crear(EMPRESA, ALTA))).toEqual([
        409,
        'EMAIL_ALREADY_REGISTERED',
      ]);
    });

    it('una carrera por el teléfono responde su 409', async () => {
      const { service, users } = armar();
      users.crearEnTransaccion.mockRejectedValue({
        code: '23505',
        table: 'user',
      });
      users.checkUserExists
        .mockResolvedValueOnce({ email: false, phoneNumber: false })
        .mockResolvedValueOnce({ email: false, phoneNumber: true });
      expect(await codigo(service.crear(EMPRESA, ALTA))).toEqual([
        409,
        'PHONE_ALREADY_REGISTERED',
      ]);
    });
  });

  describe('reenvío del acceso', () => {
    it('encola el correo, audita y avisa', async () => {
      const { service, correos, eventos } = armar();
      await expect(
        service.reenviarAcceso(EMPRESA, CUENTA, MOTIVO),
      ).resolves.toEqual({ userId: CUENTA, queued: true });
      expect(correos.encolarAccesoDeAdministrador).toHaveBeenCalledTimes(1);
      expect(auditoria).toHaveBeenCalledTimes(1);
      expect(eventos.emit).toHaveBeenCalledTimes(1);
    });

    it('404 si no es un administrador de ESA empresa, y lo busca por empresa y por rol', async () => {
      const { service, query, correos } = armar({ admin: null });
      expect(
        await codigo(service.reenviarAcceso(EMPRESA, CUENTA, MOTIVO)),
      ).toEqual([404, 'COMPANY_ADMIN_NOT_FOUND']);
      const [sql, params] = query.mock.calls.find(([s]) =>
        s.includes('FROM "admin"'),
      )!;
      expect(sql).toContain('a."distributor_id" = $1 AND a."user_id" = $2');
      expect(params).toEqual([EMPRESA, CUENTA, 'admin']);
      expect(correos.encolarAccesoDeAdministrador).not.toHaveBeenCalled();
    });

    it('404 si la cuenta no tiene correo', async () => {
      const { service } = armar({ admin: { email: null } });
      expect(
        await codigo(service.reenviarAcceso(EMPRESA, CUENTA, MOTIVO)),
      ).toEqual([404, 'COMPANY_ADMIN_NOT_FOUND']);
    });

    it('409 si está bloqueado', async () => {
      const { service, correos } = armar({ admin: { blocked: true } });
      expect(
        await codigo(service.reenviarAcceso(EMPRESA, CUENTA, MOTIVO)),
      ).toEqual([409, 'COMPANY_ADMIN_BLOCKED']);
      expect(correos.encolarAccesoDeAdministrador).not.toHaveBeenCalled();
    });

    it('429 con lo que falta si se pidió hace menos de 5 minutos', async () => {
      const { service, correos, query } = armar({ falta: 120 });
      await expect(
        service.reenviarAcceso(EMPRESA, CUENTA, MOTIVO),
      ).rejects.toMatchObject({ retryAfterSeconds: 120 });
      expect(correos.encolarAccesoDeAdministrador).not.toHaveBeenCalled();
      const consulta = query.mock.calls.find(([s]) =>
        s.includes('FROM "email_outbox"'),
      )!;
      expect(consulta[1]).toEqual([
        CUENTA,
        ESPERA_ENTRE_ACCESOS_SEGUNDOS,
        'COMPANY_ADMIN_ACCESS',
      ]);
    });
  });

  describe('bloqueo', () => {
    it.each([
      [false, true, 'OrixTech bloqueó a un administrador'],
      [true, false, 'OrixTech desbloqueó a un administrador'],
    ])('de %s a %s: cambia, audita y avisa', async (estaba, pide, title) => {
      const { service, users, eventos } = armar({ admin: { blocked: estaba } });
      await expect(
        service.bloquear(EMPRESA, CUENTA, pide, MOTIVO),
      ).resolves.toEqual({ userId: CUENTA, blocked: pide, changed: true });
      expect(users.toggleBlockUser).toHaveBeenCalledWith(
        CUENTA,
        pide,
        expect.any(Function),
      );
      expect(auditoria).toHaveBeenCalledTimes(1);
      expect(eventos.emit).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ title }),
      );
    });

    it('pedir el estado que ya tiene no hace nada', async () => {
      const { service, users, eventos } = armar({ admin: { blocked: true } });
      await expect(
        service.bloquear(EMPRESA, CUENTA, true, MOTIVO),
      ).resolves.toEqual({ userId: CUENTA, blocked: true, changed: false });
      expect(users.toggleBlockUser).not.toHaveBeenCalled();
      expect(auditoria).not.toHaveBeenCalled();
      expect(eventos.emit).not.toHaveBeenCalled();
    });

    it('si es el último activo sube el 409 y no avisa', async () => {
      const { service, users, eventos } = armar();
      const ultimo = new ConflictException('Es el último');
      users.toggleBlockUser.mockRejectedValue(ultimo);
      await expect(
        service.bloquear(EMPRESA, CUENTA, true, MOTIVO),
      ).rejects.toBe(ultimo);
      expect(eventos.emit).not.toHaveBeenCalled();
    });

    it('404 para la cuenta de otra empresa, sin bloquearla', async () => {
      const { service, users } = armar({ admin: null });
      expect(
        await codigo(service.bloquear(EMPRESA, CUENTA, true, MOTIVO)),
      ).toEqual([404, 'COMPANY_ADMIN_NOT_FOUND']);
      expect(users.toggleBlockUser).not.toHaveBeenCalled();
    });
  });
});
