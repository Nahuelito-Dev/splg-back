import { NotificarAdminEvent } from '../common/events/notificar-admin.event';
import { AdminGateway } from '../gateways/admin.gateway';
import {
  AdminNotificationsListener,
  EVENTO_AVISO_EN_VIVO,
} from './admin-notifications.listener';
import { AdminNotificationsService } from './admin-notifications.service';
import { AdminNotification } from './entities/admin-notification.entity';

function aviso(parcial: Partial<AdminNotification> = {}): AdminNotification {
  return {
    notificationId: 'n-1',
    distributorId: 'd1',
    kind: 'claim_created',
    title: 'Nuevo reclamo',
    body: 'Pedido #ABC123: Fuga',
    linkEntity: 'order',
    linkId: 'o-1',
    dedupeKey: 'claim:c-1',
    email: false,
    emailedAt: null,
    createdAt: new Date('2026-10-28T12:00:00Z'),
    traceId: null,
    recipientUserId: null,
    ...parcial,
  };
}

function evento(email = false): NotificarAdminEvent {
  return new NotificarAdminEvent(
    'd1',
    'claim_created',
    'Nuevo reclamo',
    'Pedido #ABC123: Fuga',
    { entity: 'order', id: 'o-1' },
    email,
    'claim:c-1',
  );
}

/** El correo lo encola `registrar` (con la transacción del aviso): el listener sólo empuja por el socket. */
describe('AdminNotificationsListener', () => {
  let bandeja: { registrar: jest.Mock };
  let gateway: { notifyAdmins: jest.Mock; emitirAUsuario: jest.Mock };
  let listener: AdminNotificationsListener;

  beforeEach(() => {
    bandeja = { registrar: jest.fn().mockResolvedValue(aviso()) };
    gateway = { notifyAdmins: jest.fn(), emitirAUsuario: jest.fn() };
    listener = new AdminNotificationsListener(
      bandeja as unknown as AdminNotificationsService,
      gateway as unknown as AdminGateway,
    );
  });

  it('guarda el aviso (sin manager: su propia transacción) y lo empuja a los admins de esa distribuidora', async () => {
    await listener.handle(evento(true));

    expect(bandeja.registrar).toHaveBeenCalledWith(evento(true));
    expect(gateway.notifyAdmins).toHaveBeenCalledWith(
      EVENTO_AVISO_EN_VIVO,
      expect.objectContaining({
        id: 'n-1',
        kind: 'claim_created',
        link: { entity: 'order', id: 'o-1' },
        readAt: null,
        distributorId: 'd1',
      }),
      'd1',
    );
  });

  it('un aviso para una persona (mención en el chat, 4a) va sólo a sus conexiones', async () => {
    bandeja.registrar.mockResolvedValue(aviso({ recipientUserId: 'adm-2' }));

    await listener.handle(evento());

    expect(gateway.emitirAUsuario).toHaveBeenCalledWith(
      'adm-2',
      EVENTO_AVISO_EN_VIVO,
      expect.objectContaining({ id: 'n-1', distributorId: 'd1' }),
    );
    expect(gateway.notifyAdmins).not.toHaveBeenCalled();
  });

  it('un aviso de la plataforma va a la sala de la plataforma', async () => {
    bandeja.registrar.mockResolvedValue(aviso({ distributorId: null }));

    await listener.handle(evento());

    expect(gateway.notifyAdmins).toHaveBeenCalledWith(
      EVENTO_AVISO_EN_VIVO,
      expect.objectContaining({ distributorId: null }),
      null,
    );
  });

  it('un aviso repetido (misma dedupeKey) no vuelve a emitirse', async () => {
    bandeja.registrar.mockResolvedValue(null);

    await listener.handle(evento(true));

    expect(gateway.notifyAdmins).not.toHaveBeenCalled();
    expect(gateway.emitirAUsuario).not.toHaveBeenCalled();
  });

  it('un error al guardar se registra y no llega a quien emitió', async () => {
    bandeja.registrar.mockRejectedValue(new Error('base caída'));

    await expect(listener.handle(evento(true))).resolves.toBeUndefined();

    expect(gateway.notifyAdmins).not.toHaveBeenCalled();
  });

  it('un socket caído no rompe: el aviso ya quedó guardado', async () => {
    gateway.notifyAdmins.mockImplementation(() => {
      throw new Error('socket caído');
    });

    await expect(listener.handle(evento(true))).resolves.toBeUndefined();
    expect(bandeja.registrar).toHaveBeenCalledTimes(1);
  });
});
