import type { DataSource, EntityManager } from 'typeorm';
import type { UsersService } from '../../users/users.service';
import {
  LeadDiscardReason,
  LeadEventType,
  LeadSource,
  LeadStatus,
} from '../domain/lead.enums';
import { LeadEvent } from '../entities/lead-event.entity';
import { Lead } from '../entities/lead.entity';
import { LeadCommandsService } from './lead-commands.service';
import type { LeadNoticesService } from './lead-notices.service';

const LEAD_ID = '9b1d7a52-1a3e-4d6c-9a0e-2f7b6a1d9c22';
const ACTOR = '3f1c5a52-6a3e-4d6c-9a0e-2f7b6a1d9c11';
const OTRO = '7a1c5a52-6a3e-4d6c-9a0e-2f7b6a1d9c33';

function unLead(cambios: Partial<Lead> = {}): Lead {
  return {
    leadId: LEAD_ID,
    source: LeadSource.LANDING_FORM,
    status: LeadStatus.NEW,
    contactName: 'Laura',
    companyName: null,
    city: null,
    driversCount: null,
    ordersPerDay: null,
    email: 'l@a.com',
    phone: null,
    message: null,
    formPayload: {},
    utm: null,
    assignedTo: null,
    discardReason: null,
    discardNote: null,
    convertedDistributorId: null,
    onboardingId: null,
    dedupeKey: 'k',
    lastActivityAt: new Date('2026-12-01T00:00:00Z'),
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    deletedAt: null,
    ...cambios,
  };
}

function montar(lead: Lead | null = unLead(), esSuperAdmin = true) {
  const leads = {
    create: jest.fn((d: Partial<Lead>) => ({ ...d })),
    findOne: jest.fn().mockResolvedValue(lead),
    save: jest.fn((l: Partial<Lead>) =>
      Promise.resolve({ leadId: LEAD_ID, ...l }),
    ),
    softRemove: jest.fn().mockResolvedValue(undefined),
  };
  const eventos = {
    create: jest.fn((d: Partial<LeadEvent>) => ({ ...d })),
    save: jest.fn((e: Partial<LeadEvent>) =>
      Promise.resolve({ eventId: 'ev-1', ...e }),
    ),
  };
  const manager = {
    getRepository: jest.fn((entidad: unknown) =>
      entidad === Lead ? leads : eventos,
    ),
  };
  const dataSource = {
    transaction: jest.fn((cb: (m: typeof manager) => Promise<unknown>) =>
      cb(manager),
    ),
    getRepository: jest.fn(() => leads),
  };
  const usuarios = {
    esSuperAdminActivo: jest.fn().mockResolvedValue(esSuperAdmin),
  };
  const aviso = { notificationId: 'aviso-1' };
  const avisos = {
    guardarEnLaBandeja: jest.fn().mockResolvedValue(aviso),
    empujarAlPanel: jest.fn(),
  };
  const servicio = new LeadCommandsService(
    dataSource as unknown as DataSource,
    usuarios as unknown as UsersService,
    avisos as unknown as LeadNoticesService,
  );
  return { servicio, leads, eventos, usuarios, avisos, aviso, manager };
}

async function rechazo(
  promesa: Promise<unknown>,
): Promise<Record<string, unknown>> {
  const error = await promesa.then(
    () => null,
    (e: unknown) => e,
  );
  return (
    error as { getResponse: () => Record<string, unknown> }
  ).getResponse();
}

describe('LeadCommandsService', () => {
  describe('crear', () => {
    it('guarda el lead manual con su evento «created» y el actor', async () => {
      const m = montar();
      const id = await m.servicio.crear(
        {
          contactName: 'Laura',
          email: 'l@a.com',
          source: LeadSource.MANUAL,
        },
        ACTOR,
      );
      expect(id).toBe(LEAD_ID);
      expect(m.leads.create.mock.calls[0][0]).toMatchObject({
        source: LeadSource.MANUAL,
        status: LeadStatus.NEW,
        email: 'l@a.com',
        phone: null,
      });
      expect(m.eventos.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: LeadEventType.CREATED,
          actorUserId: ACTOR,
        }),
      );
    });

    it('avisa sólo por la bandeja: guarda el aviso en la transacción y lo empuja después, sin correo', async () => {
      const m = montar();
      await m.servicio.crear(
        { contactName: 'Laura', email: 'l@a.com', source: LeadSource.MANUAL },
        ACTOR,
      );
      expect(m.avisos.guardarEnLaBandeja).toHaveBeenCalledWith(
        m.manager,
        expect.objectContaining({ leadId: LEAD_ID }),
        `${LEAD_ID}:created`,
        false,
      );
      expect(m.avisos.empujarAlPanel).toHaveBeenCalledWith(m.aviso);
    });

    it('si el aviso no se puede guardar, el alta se deshace y no se empuja nada', async () => {
      const m = montar();
      m.avisos.guardarEnLaBandeja.mockRejectedValue(new Error('base caída'));
      await expect(
        m.servicio.crear(
          { contactName: 'Laura', email: 'l@a.com', source: LeadSource.MANUAL },
          ACTOR,
        ),
      ).rejects.toThrow('base caída');
      expect(m.avisos.empujarAlPanel).not.toHaveBeenCalled();
    });

    it('sin correo ni teléfono responde 400 LEAD_CONTACT_REQUIRED', async () => {
      const m = montar();
      const cuerpo = await rechazo(
        m.servicio.crear(
          { contactName: 'Laura', source: LeadSource.MANUAL },
          ACTOR,
        ),
      );
      expect(cuerpo).toMatchObject({
        statusCode: 400,
        code: 'LEAD_CONTACT_REQUIRED',
      });
      expect(m.leads.save).not.toHaveBeenCalled();
    });

    it('con responsable lo valida y deja el evento «assigned»', async () => {
      const m = montar();
      await m.servicio.crear(
        {
          contactName: 'Laura',
          phone: '+5493415551212',
          source: LeadSource.WHATSAPP,
          assignedTo: OTRO,
        },
        ACTOR,
      );
      expect(m.usuarios.esSuperAdminActivo).toHaveBeenCalledWith(OTRO);
      expect(m.eventos.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: LeadEventType.ASSIGNED,
          payload: { from: null, to: OTRO },
        }),
      );
    });

    it('un responsable que no es del equipo responde 400 y no guarda', async () => {
      const m = montar(unLead(), false);
      const cuerpo = await rechazo(
        m.servicio.crear(
          {
            contactName: 'Laura',
            email: 'l@a.com',
            source: LeadSource.MANUAL,
            assignedTo: OTRO,
          },
          ACTOR,
        ),
      );
      expect(cuerpo).toMatchObject({
        statusCode: 400,
        code: 'LEAD_ASSIGNEE_INVALID',
      });
      expect(m.leads.save).not.toHaveBeenCalled();
    });
  });

  describe('conversión desde la alta guiada', () => {
    it('bloquea, convierte y registra el evento con empresa, alta y actor', async () => {
      const m = montar(unLead({ status: LeadStatus.WON }));
      await m.servicio.convertirDesdeAlta(
        m.manager as unknown as EntityManager,
        {
          leadId: LEAD_ID,
          distributorId: 'dist-1',
          onboardingId: 'alta-1',
          actorUserId: ACTOR,
        },
      );
      expect(m.leads.findOne).toHaveBeenCalledWith({
        where: { leadId: LEAD_ID },
        lock: { mode: 'pessimistic_write' },
      });
      expect(m.leads.save).toHaveBeenCalledWith(
        expect.objectContaining({
          status: LeadStatus.CUSTOMER,
          convertedDistributorId: 'dist-1',
          onboardingId: 'alta-1',
        }),
      );
      expect(m.eventos.save).toHaveBeenCalledWith(
        expect.objectContaining({
          leadId: LEAD_ID,
          type: LeadEventType.CONVERTED,
          fromStatus: LeadStatus.WON,
          toStatus: LeadStatus.CUSTOMER,
          actorUserId: ACTOR,
          payload: { distributorId: 'dist-1', onboardingId: 'alta-1' },
        }),
      );
    });

    it.each([
      [LeadStatus.DISCARDED, 'LEAD_NOT_CONVERTIBLE'],
      [LeadStatus.CUSTOMER, 'LEAD_CUSTOMER_IS_FINAL'],
    ])('no convierte un lead %s (%s)', async (status, code) => {
      const m = montar(unLead({ status }));
      await expect(
        m.servicio.convertirDesdeAlta(m.manager as unknown as EntityManager, {
          leadId: LEAD_ID,
          distributorId: 'dist-1',
          onboardingId: 'alta-1',
          actorUserId: ACTOR,
        }),
      ).rejects.toMatchObject({ response: { code } });
      expect(m.leads.save).not.toHaveBeenCalled();
      expect(m.eventos.save).not.toHaveBeenCalled();
    });

    it('valida sin escribir para el paso validate', async () => {
      const m = montar(unLead({ status: LeadStatus.NEW }));
      await m.servicio.validarConvertible(LEAD_ID);
      expect(m.leads.findOne).toHaveBeenCalledWith({
        where: { leadId: LEAD_ID },
      });
      expect(m.leads.save).not.toHaveBeenCalled();
      expect(m.eventos.save).not.toHaveBeenCalled();
    });

    it('en validate informa 404 si el lead no existe o fue dado de baja', async () => {
      const m = montar(null);
      await expect(
        m.servicio.validarConvertible(LEAD_ID),
      ).rejects.toMatchObject({
        response: { code: 'LEAD_NOT_FOUND' },
      });
      expect(m.leads.save).not.toHaveBeenCalled();
    });
  });

  describe('actualizar', () => {
    it('cambia los datos, recalcula la clave de repetidos y toca la actividad', async () => {
      const lead = unLead();
      const m = montar(lead);
      await m.servicio.actualizar(
        LEAD_ID,
        { city: 'Posadas', email: 'nuevo@a.com' },
        ACTOR,
      );
      const guardado = m.leads.save.mock.calls[0][0] as Lead;
      expect(guardado.city).toBe('Posadas');
      expect(guardado.email).toBe('nuevo@a.com');
      expect(guardado.dedupeKey).not.toBe('k');
      expect(guardado.lastActivityAt.getTime()).toBeGreaterThan(
        new Date('2026-12-01T00:00:00Z').getTime(),
      );
    });

    it('un null borra el dato; lo que no viene queda como estaba', async () => {
      const m = montar(unLead({ city: 'Posadas', phone: '+5493415551212' }));
      await m.servicio.actualizar(LEAD_ID, { city: null }, ACTOR);
      const guardado = m.leads.save.mock.calls[0][0] as Lead;
      expect(guardado.city).toBeNull();
      expect(guardado.phone).toBe('+5493415551212');
      expect(guardado.contactName).toBe('Laura');
    });

    it('si el lead se quedaría sin correo ni teléfono responde 400', async () => {
      const m = montar(unLead({ email: 'l@a.com', phone: null }));
      const cuerpo = await rechazo(
        m.servicio.actualizar(LEAD_ID, { email: null }, ACTOR),
      );
      expect(cuerpo).toMatchObject({ code: 'LEAD_CONTACT_REQUIRED' });
      expect(m.leads.save).not.toHaveBeenCalled();
    });

    it.each([LeadStatus.CUSTOMER, LeadStatus.DISCARDED])(
      'un lead %s no se edita (409)',
      async (status) => {
        const m = montar(unLead({ status }));
        const cuerpo = await rechazo(
          m.servicio.actualizar(LEAD_ID, { city: 'X' }, ACTOR),
        );
        expect(cuerpo).toMatchObject({
          statusCode: 409,
          code: 'LEAD_CLOSED_FOR_EDITING',
        });
        expect(m.leads.save).not.toHaveBeenCalled();
      },
    );

    it('cambiar el responsable deja el evento «assigned» con el de antes y el de ahora', async () => {
      const m = montar(unLead({ assignedTo: ACTOR }));
      await m.servicio.actualizar(LEAD_ID, { assignedTo: OTRO }, ACTOR);
      expect(m.eventos.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: LeadEventType.ASSIGNED,
          payload: { from: ACTOR, to: OTRO },
          actorUserId: ACTOR,
        }),
      );
    });

    it('mandar el mismo responsable no deja evento', async () => {
      const m = montar(unLead({ assignedTo: OTRO }));
      await m.servicio.actualizar(LEAD_ID, { assignedTo: OTRO }, ACTOR);
      expect(m.eventos.create).not.toHaveBeenCalled();
    });

    it('un lead que no existe responde 404', async () => {
      const m = montar(null);
      const cuerpo = await rechazo(
        m.servicio.actualizar(LEAD_ID, { city: 'X' }, ACTOR),
      );
      expect(cuerpo).toMatchObject({ statusCode: 404, code: 'LEAD_NOT_FOUND' });
    });
  });

  describe('cambiarEstado', () => {
    it('avanza, bloquea la fila y deja el evento con de dónde a dónde', async () => {
      const m = montar(unLead());
      await m.servicio.cambiarEstado(
        LEAD_ID,
        { status: LeadStatus.CONTACTED, note: 'Lo llamé' },
        ACTOR,
      );
      expect(m.leads.findOne).toHaveBeenCalledWith(
        expect.objectContaining({ lock: { mode: 'pessimistic_write' } }),
      );
      expect((m.leads.save.mock.calls[0][0] as Lead).status).toBe(
        LeadStatus.CONTACTED,
      );
      expect(m.eventos.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: LeadEventType.STATUS_CHANGED,
          fromStatus: LeadStatus.NEW,
          toStatus: LeadStatus.CONTACTED,
          note: 'Lo llamé',
          actorUserId: ACTOR,
        }),
      );
    });

    it('no retrocede: 409 y no se guarda nada', async () => {
      const m = montar(unLead({ status: LeadStatus.CONTACTED }));
      const cuerpo = await rechazo(
        m.servicio.cambiarEstado(LEAD_ID, { status: LeadStatus.NEW }, ACTOR),
      );
      expect(cuerpo).toMatchObject({
        statusCode: 409,
        code: 'LEAD_STATUS_TRANSITION_INVALID',
      });
      expect(m.leads.save).not.toHaveBeenCalled();
      expect(m.eventos.save).not.toHaveBeenCalled();
    });

    it('customer a mano responde 409 LEAD_CUSTOMER_NOT_MANUAL', async () => {
      const m = montar(unLead({ status: LeadStatus.WON }));
      const cuerpo = await rechazo(
        m.servicio.cambiarEstado(
          LEAD_ID,
          { status: LeadStatus.CUSTOMER },
          ACTOR,
        ),
      );
      expect(cuerpo).toMatchObject({
        statusCode: 409,
        code: 'LEAD_CUSTOMER_NOT_MANUAL',
      });
    });

    it('descartar sin motivo responde 422', async () => {
      const m = montar(unLead());
      const cuerpo = await rechazo(
        m.servicio.cambiarEstado(
          LEAD_ID,
          { status: LeadStatus.DISCARDED },
          ACTOR,
        ),
      );
      expect(cuerpo).toMatchObject({
        statusCode: 422,
        code: 'LEAD_DISCARD_REASON_REQUIRED',
      });
    });

    it('descartar con motivo lo guarda en el lead y en el evento', async () => {
      const m = montar(unLead());
      await m.servicio.cambiarEstado(
        LEAD_ID,
        {
          status: LeadStatus.DISCARDED,
          discardReason: LeadDiscardReason.OTHER,
          discardNote: 'Cerró',
        },
        ACTOR,
      );
      const guardado = m.leads.save.mock.calls[0][0] as Lead;
      expect(guardado).toMatchObject({
        status: LeadStatus.DISCARDED,
        discardReason: LeadDiscardReason.OTHER,
        discardNote: 'Cerró',
      });
      expect(m.eventos.create).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: { discardReason: 'other', discardNote: 'Cerró' },
        }),
      );
    });

    it('con el motivo «otro» y sin explicación responde 422', async () => {
      const m = montar(unLead());
      const cuerpo = await rechazo(
        m.servicio.cambiarEstado(
          LEAD_ID,
          {
            status: LeadStatus.DISCARDED,
            discardReason: LeadDiscardReason.OTHER,
          },
          ACTOR,
        ),
      );
      expect(cuerpo).toMatchObject({
        statusCode: 422,
        code: 'LEAD_DISCARD_NOTE_REQUIRED',
      });
    });

    it('reabrir limpia el motivo y deja de dónde venía', async () => {
      const m = montar(
        unLead({
          status: LeadStatus.DISCARDED,
          discardReason: LeadDiscardReason.NO_BUDGET,
        }),
      );
      await m.servicio.cambiarEstado(
        LEAD_ID,
        { status: LeadStatus.IN_REVIEW, note: 'Volvió' },
        ACTOR,
      );
      expect(m.leads.save.mock.calls[0][0]).toMatchObject({
        status: LeadStatus.IN_REVIEW,
        discardReason: null,
        discardNote: null,
      });
      expect(m.eventos.create).toHaveBeenCalledWith(
        expect.objectContaining({
          fromStatus: LeadStatus.DISCARDED,
          toStatus: LeadStatus.IN_REVIEW,
          payload: { reopenedFrom: 'no_budget' },
        }),
      );
    });

    it('reabrir sin nota responde 422', async () => {
      const m = montar(
        unLead({
          status: LeadStatus.DISCARDED,
          discardReason: LeadDiscardReason.NO_BUDGET,
        }),
      );
      const cuerpo = await rechazo(
        m.servicio.cambiarEstado(
          LEAD_ID,
          { status: LeadStatus.IN_REVIEW },
          ACTOR,
        ),
      );
      expect(cuerpo).toMatchObject({
        statusCode: 422,
        code: 'LEAD_REOPEN_NOTE_REQUIRED',
      });
    });

    it('un cliente no cambia de estado (409 LEAD_CUSTOMER_IS_FINAL)', async () => {
      const m = montar(unLead({ status: LeadStatus.CUSTOMER }));
      const cuerpo = await rechazo(
        m.servicio.cambiarEstado(LEAD_ID, { status: LeadStatus.WON }, ACTOR),
      );
      expect(cuerpo).toMatchObject({ code: 'LEAD_CUSTOMER_IS_FINAL' });
    });
  });

  describe('agregarNota', () => {
    it.each([LeadStatus.NEW, LeadStatus.CUSTOMER, LeadStatus.DISCARDED])(
      'se puede en un lead %s y cuenta como actividad',
      async (status) => {
        const m = montar(unLead({ status }));
        const evento = await m.servicio.agregarNota(
          LEAD_ID,
          { note: 'Hablamos' },
          ACTOR,
        );
        expect(evento).toMatchObject({
          type: LeadEventType.NOTE,
          note: 'Hablamos',
          actorUserId: ACTOR,
        });
        expect(
          (m.leads.save.mock.calls[0][0] as Lead).lastActivityAt.getTime(),
        ).toBeGreaterThan(new Date('2026-12-01T00:00:00Z').getTime());
      },
    );
  });

  describe('darDeBaja', () => {
    it('es una baja lógica del lead cargado', async () => {
      const lead = unLead();
      const m = montar(lead);
      await m.servicio.darDeBaja(LEAD_ID);
      expect(m.leads.softRemove).toHaveBeenCalledWith(lead);
    });

    it('un lead que ya es cliente no se da de baja (409)', async () => {
      const m = montar(unLead({ status: LeadStatus.CUSTOMER }));
      const cuerpo = await rechazo(m.servicio.darDeBaja(LEAD_ID));
      expect(cuerpo).toMatchObject({
        statusCode: 409,
        code: 'LEAD_IS_CUSTOMER',
      });
      expect(m.leads.softRemove).not.toHaveBeenCalled();
    });

    it('uno que no existe responde 404', async () => {
      const m = montar(null);
      const cuerpo = await rechazo(m.servicio.darDeBaja(LEAD_ID));
      expect(cuerpo).toMatchObject({ statusCode: 404 });
    });
  });
});
