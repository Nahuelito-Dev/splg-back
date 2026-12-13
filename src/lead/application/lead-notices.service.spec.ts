import type { ConfigService } from '@nestjs/config';
import { llamada } from '../testing/llamadas';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { EntityManager } from 'typeorm';
import { EVENTO_NOTIFICAR_ADMIN } from '../../common/events/notificar-admin.event';
import type { EnlacesDeLaApp } from '../../email/enlaces-de-la-app';
import type { EmailSenderPort } from '../../email/ports/email-sender.port';
import type { AdminNotificationsService } from '../../admin-notifications/admin-notifications.service';
import { EVENTO_AVISO_EN_VIVO } from '../../admin-notifications/admin-notifications.listener';
import type { AdminNotification } from '../../admin-notifications/entities/admin-notification.entity';
import type { AdminGateway } from '../../gateways/admin.gateway';
import type { UsersService } from '../../users/users.service';
import { LeadSource, LeadStatus } from '../domain/lead.enums';
import type { Lead } from '../entities/lead.entity';
import {
  AVISO_LEAD_NUEVO,
  AVISO_LEAD_REPETIDO,
  AVISO_LEAD_SIN_TOCAR,
  CORREO_DE_LEAD,
  LeadNoticesService,
} from './lead-notices.service';

const LEAD_ID = '9b1d7a52-1a3e-4d6c-9a0e-2f7b6a1d9c22';

function unLead(cambios: Partial<Lead> = {}): Lead {
  return {
    leadId: LEAD_ID,
    source: LeadSource.LANDING_FORM,
    status: LeadStatus.NEW,
    contactName: 'Laura Gómez',
    companyName: 'Gas del Litoral',
    city: 'Posadas',
    driversCount: 4,
    ordersPerDay: null,
    email: 'laura@gasdellitoral.com',
    phone: '+5493764567890',
    message: 'Quiero una <b>demo</b>',
    lastActivityAt: new Date('2026-12-01T10:00:00Z'),
    ...cambios,
  } as Lead;
}

function montar(casillas: string[] = []) {
  const correo = { send: jest.fn().mockResolvedValue(undefined) };
  const eventos = { emit: jest.fn() };
  const usuarios = {
    emailsDeSuperAdmins: jest.fn().mockResolvedValue(['admin@orix.com']),
  };
  const bandeja = {
    registrar: jest.fn().mockResolvedValue({ notificationId: 'aviso-1' }),
  };
  const gateway = { notifyPlatform: jest.fn() };
  const servicio = new LeadNoticesService(
    {
      get: jest.fn(() => ({ ingestSecret: 's', notifyEmails: casillas })),
    } as unknown as ConfigService,
    correo as unknown as EmailSenderPort,
    {
      panel: (ruta: string) => `https://panel.test/${ruta}`,
    } as unknown as EnlacesDeLaApp,
    usuarios as unknown as UsersService,
    eventos as unknown as EventEmitter2,
    bandeja as unknown as AdminNotificationsService,
    gateway as unknown as AdminGateway,
  );
  return { servicio, correo, eventos, usuarios, bandeja, gateway };
}

describe('LeadNoticesService', () => {
  describe('destinatarios', () => {
    it('usa las casillas configuradas', async () => {
      const m = montar(['ventas@orix.com']);
      await expect(m.servicio.destinatarios()).resolves.toEqual([
        'ventas@orix.com',
      ]);
      expect(m.usuarios.emailsDeSuperAdmins).not.toHaveBeenCalled();
    });

    it('sin casillas avisa a los administradores generales', async () => {
      const m = montar();
      await expect(m.servicio.destinatarios()).resolves.toEqual([
        'admin@orix.com',
      ]);
    });
  });

  describe('encolarCorreo', () => {
    const manager = {} as EntityManager;

    it('encola un correo por destinatario, en la transacción, con clave propia y el enlace a la ficha', async () => {
      const m = montar();
      await m.servicio.encolarCorreo(
        manager,
        unLead(),
        `${LEAD_ID}:created`,
        false,
        ['a@orix.com', 'b@orix.com'],
      );
      expect(m.correo.send).toHaveBeenCalledTimes(2);
      const primero = llamada(m.correo.send, 0)[0] as {
        to: string;
        subject: string;
        html: string;
        manager: EntityManager;
        dedupeKey: string;
        registro: { type: string };
      };
      expect(primero).toMatchObject({
        to: 'a@orix.com',
        subject: 'Nuevo lead: Laura Gómez (Gas del Litoral)',
        manager,
        dedupeKey: `lead-notice:${LEAD_ID}:created:a@orix.com`,
        registro: { type: CORREO_DE_LEAD },
      });
      expect(primero.html).toContain(
        `https://panel.test/platform/leads/${LEAD_ID}`,
      );
      expect(primero.html).toContain('+5493764567890');
      expect(primero.html).not.toContain('<b>demo</b>');
      expect(
        (llamada(m.correo.send, 1)[0] as { dedupeKey: string }).dedupeKey,
      ).toBe(`lead-notice:${LEAD_ID}:created:b@orix.com`);
    });

    it('si volvió a escribir, el asunto lo dice', async () => {
      const m = montar();
      await m.servicio.encolarCorreo(manager, unLead(), 'k', true, [
        'a@orix.com',
      ]);
      expect(
        (llamada(m.correo.send, 0)[0] as { subject: string }).subject,
      ).toBe('Laura Gómez (Gas del Litoral) volvió a escribir');
    });

    it('sin destinatarios no encola nada ni falla', async () => {
      const m = montar();
      await m.servicio.encolarCorreo(manager, unLead(), 'k', false, []);
      expect(m.correo.send).not.toHaveBeenCalled();
    });

    it('un lead sin empresa ni mensaje se arma igual', async () => {
      const m = montar();
      await m.servicio.encolarCorreo(
        manager,
        unLead({ companyName: null, message: null, driversCount: null }),
        'k',
        false,
        ['a@orix.com'],
      );
      expect(
        (llamada(m.correo.send, 0)[0] as { subject: string }).subject,
      ).toBe('Nuevo lead: Laura Gómez');
    });
  });

  describe('bandeja', () => {
    const manager = {} as EntityManager;

    it('un lead nuevo guarda en la transacción un aviso de la plataforma que lleva a su ficha', async () => {
      const m = montar();
      const aviso = await m.servicio.guardarEnLaBandeja(
        manager,
        unLead(),
        `${LEAD_ID}:created`,
        false,
      );
      expect(aviso).toEqual({ notificationId: 'aviso-1' });
      expect(m.bandeja.registrar).toHaveBeenCalledWith(
        expect.objectContaining({
          distributorId: null,
          kind: AVISO_LEAD_NUEVO,
          link: { entity: 'lead', id: LEAD_ID },
          dedupeKey: `lead:${LEAD_ID}:created`,
          email: false,
        }),
        manager,
      );
      expect(m.eventos.emit).not.toHaveBeenCalled();
    });

    it('uno que volvió a escribir usa el tipo de repetido', async () => {
      const m = montar();
      await m.servicio.guardarEnLaBandeja(manager, unLead(), 'k', true);
      expect(m.bandeja.registrar).toHaveBeenCalledWith(
        expect.objectContaining({ kind: AVISO_LEAD_REPETIDO }),
        manager,
      );
    });

    it('empuja el aviso guardado a la sala de la plataforma', () => {
      const m = montar();
      m.servicio.empujarAlPanel({
        notificationId: 'aviso-1',
        kind: AVISO_LEAD_NUEVO,
        title: 'Nuevo lead',
        body: 'x',
        createdAt: new Date('2026-12-05T00:00:00Z'),
      } as AdminNotification);
      expect(m.gateway.notifyPlatform).toHaveBeenCalledWith(
        EVENTO_AVISO_EN_VIVO,
        expect.objectContaining({ id: 'aviso-1', kind: AVISO_LEAD_NUEVO }),
      );
    });

    it('un aviso repetido (null) no se empuja', () => {
      const m = montar();
      m.servicio.empujarAlPanel(null);
      expect(m.gateway.notifyPlatform).not.toHaveBeenCalled();
    });

    it('si el socket falla no se propaga', () => {
      const m = montar();
      m.gateway.notifyPlatform.mockImplementation(() => {
        throw new Error('sin socket');
      });
      expect(() =>
        m.servicio.empujarAlPanel({ notificationId: 'a' } as AdminNotification),
      ).not.toThrow();
    });

    it('el recordatorio lleva la hora de la última actividad en la clave', () => {
      const m = montar();
      m.servicio.recordarSinTocar(unLead());
      expect(m.eventos.emit).toHaveBeenCalledWith(
        EVENTO_NOTIFICAR_ADMIN,
        expect.objectContaining({
          distributorId: null,
          kind: AVISO_LEAD_SIN_TOCAR,
          dedupeKey: `lead:${LEAD_ID}:untouched:${new Date('2026-12-01T10:00:00Z').getTime()}`,
        }),
      );
    });

    it('si emitir el recordatorio falla no se propaga', () => {
      const m = montar();
      m.eventos.emit.mockImplementation(() => {
        throw new Error('sin emisor');
      });
      expect(() => m.servicio.recordarSinTocar(unLead())).not.toThrow();
    });
  });

  describe('sinFallar', () => {
    it('absorbe el error de la acción', async () => {
      const m = montar();
      await expect(
        m.servicio.sinFallar(() => Promise.reject(new Error('x'))),
      ).resolves.toBeUndefined();
    });
  });
});
