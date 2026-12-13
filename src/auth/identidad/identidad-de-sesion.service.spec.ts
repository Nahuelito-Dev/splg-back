import { User } from '../../users/entities/user.entity';
import { UsersService } from '../../users/users.service';
import { IdentidadDeSesionService } from './identidad-de-sesion.service';

/**
 * La identidad sale del `firebase_uid`. El correo es un respaldo para la cuenta
 * que todavía no tiene uid, y sólo con el correo verificado en el token.
 */
describe('IdentidadDeSesionService', () => {
  let users: { findParaSesion: jest.Mock; vincularFirebaseUid: jest.Mock };
  let service: IdentidadDeSesionService;
  let porUid: Record<string, User>;
  let porEmail: Record<string, User>;

  const usuario = (datos: Partial<User>): User =>
    ({ userId: 'u-1', email: 'ana@splg.com', ...datos }) as User;

  const token = (datos: {
    uid?: string;
    email?: string;
    emailVerified?: boolean;
  }) => ({
    uid: 'uid-ana',
    email: 'ana@splg.com',
    emailVerified: true,
    ...datos,
  });

  beforeEach(() => {
    porUid = {};
    porEmail = {};
    users = {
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
    service = new IdentidadDeSesionService(users as unknown as UsersService);
  });

  it('con uid: el usuario es el del uid, sin mirar el correo', async () => {
    const ana = usuario({ firebaseUid: 'uid-ana' });
    porUid['uid-ana'] = ana;
    // El correo del token es de otra cuenta: no importa, manda el uid.
    porEmail['otra@splg.com'] = usuario({ userId: 'u-2', firebaseUid: 'x' });

    await expect(
      service.resolver(token({ email: 'otra@splg.com' }), 'completo'),
    ).resolves.toBe(ana);

    expect(users.findParaSesion).toHaveBeenCalledTimes(1);
    expect(users.findParaSesion).toHaveBeenCalledWith(
      { firebaseUid: 'uid-ana' },
      'completo',
    );
    expect(users.vincularFirebaseUid).not.toHaveBeenCalled();
  });

  it('con uid y el correo sin verificar: entra igual (el uid es la identidad)', async () => {
    porUid['uid-ana'] = usuario({ firebaseUid: 'uid-ana' });

    await expect(
      service.resolver(token({ emailVerified: false }), 'liviano'),
    ).resolves.toMatchObject({ userId: 'u-1' });
  });

  it('sin uid en la base y correo verificado: se vincula una vez y entra', async () => {
    porEmail['ana@splg.com'] = usuario({ firebaseUid: undefined });

    const resuelto = await service.resolver(token({}), 'completo');

    expect(users.vincularFirebaseUid).toHaveBeenCalledTimes(1);
    expect(users.vincularFirebaseUid).toHaveBeenCalledWith('u-1', 'uid-ana');
    expect(resuelto).toMatchObject({ userId: 'u-1', firebaseUid: 'uid-ana' });
  });

  it('ya vinculado: el segundo pedido entra por uid y no vuelve a vincular', async () => {
    const ana = usuario({ firebaseUid: undefined });
    porEmail['ana@splg.com'] = ana;
    users.vincularFirebaseUid.mockImplementation(() => {
      porUid['uid-ana'] = ana;
      return Promise.resolve(true);
    });

    await service.resolver(token({}), 'completo');
    await service.resolver(token({}), 'completo');

    expect(users.vincularFirebaseUid).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['false', false],
    ['ausente', undefined],
    ['un texto «true»', 'true' as unknown as boolean],
  ])(
    'sin uid en la base y email_verified %s: no se vincula ni entra',
    async (_caso, emailVerified) => {
      porEmail['ana@splg.com'] = usuario({ firebaseUid: undefined });

      await expect(
        service.resolver(
          { uid: 'uid-ana', email: 'ana@splg.com', emailVerified } as never,
          'completo',
        ),
      ).resolves.toBeNull();

      expect(users.vincularFirebaseUid).not.toHaveBeenCalled();
      // Ni siquiera se busca por correo.
      expect(users.findParaSesion).toHaveBeenCalledTimes(1);
    },
  );

  it('el usuario del correo ya tiene OTRO uid: no se pisa y no entra', async () => {
    const ana = usuario({ firebaseUid: 'uid-original' });
    porEmail['ana@splg.com'] = ana;

    await expect(
      service.resolver(token({ uid: 'uid-impostor' }), 'completo'),
    ).resolves.toBeNull();

    expect(users.vincularFirebaseUid).not.toHaveBeenCalled();
    expect(ana.firebaseUid).toBe('uid-original');
  });

  it('la base no vinculó y el uid es de otra fila: no entra', async () => {
    const ana = usuario({ firebaseUid: undefined });
    porEmail['ana@splg.com'] = ana;
    users.vincularFirebaseUid.mockImplementation(() => {
      porUid['uid-ana'] = usuario({ userId: 'otro', firebaseUid: 'uid-ana' });
      return Promise.resolve(false);
    });

    await expect(service.resolver(token({}), 'completo')).resolves.toBeNull();
    expect(ana.firebaseUid).toBeUndefined();
  });

  it('la base no vinculó porque otro pedido del mismo ingreso ya lo hizo: entra', async () => {
    const ana = usuario({ firebaseUid: undefined });
    porEmail['ana@splg.com'] = ana;
    const vinculadaPorElOtro = usuario({ firebaseUid: 'uid-ana' });
    users.vincularFirebaseUid.mockImplementation(() => {
      porUid['uid-ana'] = vinculadaPorElOtro;
      return Promise.resolve(false);
    });

    await expect(service.resolver(token({}), 'completo')).resolves.toBe(
      vinculadaPorElOtro,
    );
  });

  it('otro pedido del mismo ingreso lo vinculó entre las dos búsquedas: entra sin volver a vincular', async () => {
    // Al buscar por uid todavía no estaba; al buscar por correo ya tiene el uid de este token.
    const ana = usuario({ firebaseUid: 'uid-ana' });
    porEmail['ana@splg.com'] = ana;

    await expect(service.resolver(token({}), 'completo')).resolves.toBe(ana);

    expect(users.vincularFirebaseUid).not.toHaveBeenCalled();
  });

  it('nadie con ese uid ni con ese correo: sin identidad', async () => {
    await expect(service.resolver(token({}), 'completo')).resolves.toBeNull();
    expect(users.vincularFirebaseUid).not.toHaveBeenCalled();
  });

  it('token sin uid: sin identidad, sin consultar la base', async () => {
    await expect(
      service.resolver(token({ uid: '' }), 'completo'),
    ).resolves.toBeNull();
    expect(users.findParaSesion).not.toHaveBeenCalled();
  });

  it('token sin correo y sin usuario por uid: sin identidad', async () => {
    await expect(
      service.resolver(token({ email: '' }), 'completo'),
    ).resolves.toBeNull();
    expect(users.findParaSesion).toHaveBeenCalledTimes(1);
  });

  it('una caída de la base se propaga: no es «usuario inexistente»', async () => {
    users.findParaSesion.mockRejectedValue(new Error('connection terminated'));

    await expect(service.resolver(token({}), 'completo')).rejects.toThrow(
      'connection terminated',
    );
  });

  it('pide el perfil que le indican (liviano para los sockets)', async () => {
    porEmail['ana@splg.com'] = usuario({ firebaseUid: undefined });

    await service.resolver(token({}), 'liviano');

    expect(users.findParaSesion.mock.calls).toEqual([
      [{ firebaseUid: 'uid-ana' }, 'liviano'],
      [{ email: 'ana@splg.com' }, 'liviano'],
    ]);
  });
});
