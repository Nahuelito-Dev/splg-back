import { VerificacionDeCorreoListener } from './verificacion-de-correo.listener';
import { EmailService } from './email.service';
import { RoleType } from '../common/constants/role-type.enum';
import { UsuarioRegistradoEvent } from '../registro/events/usuario-registrado.event';

describe('VerificacionDeCorreoListener', () => {
  const sendVerificationEmail = jest.fn().mockResolvedValue(undefined);
  const listener = new VerificacionDeCorreoListener({
    sendVerificationEmail,
  } as unknown as EmailService);

  beforeEach(() => sendVerificationEmail.mockClear());

  it('manda el correo de verificación a un cliente nuevo', async () => {
    await listener.handle(
      new UsuarioRegistradoEvent(
        'u1',
        'ana@correo.com',
        'Ana',
        RoleType.CUSTOMER,
      ),
    );
    expect(sendVerificationEmail).toHaveBeenCalledWith('ana@correo.com', 'Ana');
  });

  it.each([RoleType.DELIVERY, RoleType.ADMIN, RoleType.SUPER_ADMIN])(
    'no se lo manda a un %s',
    async (rol) => {
      await listener.handle(
        new UsuarioRegistradoEvent('u1', 'x@correo.com', 'X', rol),
      );
      expect(sendVerificationEmail).not.toHaveBeenCalled();
    },
  );
});
