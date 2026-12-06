import type { Repository } from 'typeorm';
import { llamada, llamadas } from '../testing/llamadas';
import {
  LeadDiscardReason,
  LeadEventType,
  LeadSource,
  LeadStatus,
} from '../domain/lead.enums';
import type { UsersService } from '../../users/users.service';
import type { LeadEvent } from '../entities/lead-event.entity';
import type { Lead } from '../entities/lead.entity';
import type { QueryLeadsDto } from '../presentation/dto/lead-input.dto';
import { LeadQueriesService, LOTE_DE_EXPORTE } from './lead-queries.service';

const LEAD_ID = '9b1d7a52-1a3e-4d6c-9a0e-2f7b6a1d9c22';
const YO = '3f1c5a52-6a3e-4d6c-9a0e-2f7b6a1d9c11';
const OTRO = '7a1c5a52-6a3e-4d6c-9a0e-2f7b6a1d9c33';

function unLead(cambios: Partial<Lead> = {}): Lead {
  return {
    leadId: LEAD_ID,
    source: LeadSource.LANDING_FORM,
    status: LeadStatus.NEW,
    contactName: 'Laura',
    companyName: 'Gas del Litoral',
    city: 'Posadas',
    driversCount: 3,
    ordersPerDay: null,
    email: 'l@a.com',
    phone: '+5493415551212',
    message: 'hola',
    formPayload: { contactName: 'Laura' },
    utm: { utmSource: 'google' },
    assignee: { userId: YO, fullName: 'Soporte' },
    assignedTo: YO,
    discardReason: null,
    discardNote: null,
    convertedDistributor: null,
    convertedDistributorId: null,
    onboardingId: null,
    dedupeKey: 'k',
    lastActivityAt: new Date('2026-12-02T00:00:00Z'),
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-02T00:00:00Z'),
    deletedAt: null,
    ...cambios,
  } as unknown as Lead;
}

/** Un QueryBuilder que sólo anota lo que se le pide. */
function constructor_(resultado: {
  many?: Lead[];
  total?: number;
  one?: Lead | null;
  raw?: Array<{ status: string; n: string }>;
}) {
  const qb: Record<string, jest.Mock> = {};
  for (const m of [
    'select',
    'addSelect',
    'leftJoinAndSelect',
    'where',
    'andWhere',
    'orderBy',
    'addOrderBy',
    'groupBy',
    'take',
    'skip',
  ]) {
    qb[m] = jest.fn().mockReturnValue(qb);
  }
  qb.getManyAndCount = jest
    .fn()
    .mockResolvedValue([resultado.many ?? [], resultado.total ?? 0]);
  qb.getMany = jest.fn().mockResolvedValue(resultado.many ?? []);
  qb.getOne = jest.fn().mockResolvedValue(resultado.one ?? null);
  qb.getRawMany = jest.fn().mockResolvedValue(resultado.raw ?? []);
  return qb;
}

function montar(qbs: Array<ReturnType<typeof constructor_>>) {
  const cola = [...qbs];
  const leads = {
    createQueryBuilder: jest.fn(() => cola.shift() ?? constructor_({})),
  };
  const eventos = {
    createQueryBuilder: jest.fn(() => cola.shift() ?? constructor_({})),
  };
  const usuarios = { superAdminsActivos: jest.fn().mockResolvedValue([]) };
  const servicio = new LeadQueriesService(
    leads as unknown as Repository<Lead>,
    eventos as unknown as Repository<LeadEvent>,
    usuarios as unknown as UsersService,
  );
  return { servicio, leads, eventos, usuarios };
}

const consulta = (cambios: Partial<QueryLeadsDto> = {}): QueryLeadsDto =>
  ({ limit: 20, offset: 0, ...cambios }) as QueryLeadsDto;

function condiciones(qb: Record<string, jest.Mock>): string {
  return llamadas(qb.andWhere)
    .map((c) => String(c[0]))
    .join(' | ');
}

describe('LeadQueriesService', () => {
  describe('responsables', () => {
    it('devuelve sólo id, nombre y correo, con relleno si faltan', async () => {
      const { servicio, usuarios } = montar([]);
      usuarios.superAdminsActivos.mockResolvedValue([
        {
          userId: YO,
          fullName: ' Ana ',
          email: 'ana@orix.com',
          blocked: false,
        },
        { userId: OTRO },
      ]);
      await expect(servicio.responsables()).resolves.toStrictEqual([
        { userId: YO, fullName: 'Ana', email: 'ana@orix.com' },
        { userId: OTRO, fullName: 'Sin nombre', email: null },
      ]);
    });
  });

  describe('listar', () => {
    it('ordena por última actividad, pagina y devuelve total y conteo por estado con ceros', async () => {
      const principal = constructor_({ many: [unLead()], total: 31 });
      const conteo = constructor_({
        raw: [
          { status: 'new', n: '12' },
          { status: 'won', n: '3' },
        ],
      });
      const m = montar([principal, conteo]);
      const r = await m.servicio.listar(
        consulta({ limit: 10, offset: 20 }),
        YO,
      );

      expect(r.total).toBe(31);
      expect(r.items).toHaveLength(1);
      expect(r.items[0]).toMatchObject({
        leadId: LEAD_ID,
        assignedTo: { userId: YO, name: 'Soporte' },
        lastActivityAt: '2026-12-02T00:00:00.000Z',
      });
      expect(r.counts).toEqual({
        new: 12,
        in_review: 0,
        contacted: 0,
        in_progress: 0,
        won: 3,
        customer: 0,
        discarded: 0,
      });
      expect(principal.orderBy).toHaveBeenCalledWith(
        'l.lastActivityAt',
        'DESC',
      );
      expect(principal.take).toHaveBeenCalledWith(10);
      expect(principal.skip).toHaveBeenCalledWith(20);
    });

    it('filtra por estado y origen', async () => {
      const principal = constructor_({});
      const m = montar([principal, constructor_({})]);
      await m.servicio.listar(
        consulta({
          status: [LeadStatus.NEW, LeadStatus.WON],
          source: [LeadSource.MANUAL],
        }),
        YO,
      );
      expect(principal.andWhere).toHaveBeenCalledWith(
        'l.status IN (:...estados)',
        {
          estados: [LeadStatus.NEW, LeadStatus.WON],
        },
      );
      expect(principal.andWhere).toHaveBeenCalledWith(
        'l.source IN (:...origenes)',
        { origenes: [LeadSource.MANUAL] },
      );
    });

    it('«me» filtra por quien pide; «none» por sin responsable; un id, por ese integrante', async () => {
      const yo = constructor_({});
      const ninguno = constructor_({});
      const uno = constructor_({});
      const m = montar([
        yo,
        constructor_({}),
        ninguno,
        constructor_({}),
        uno,
        constructor_({}),
      ]);
      await m.servicio.listar(consulta({ assignedTo: 'me' }), YO);
      await m.servicio.listar(consulta({ assignedTo: 'none' }), YO);
      await m.servicio.listar(consulta({ assignedTo: OTRO }), YO);
      expect(yo.andWhere).toHaveBeenCalledWith('l.assignedTo = :yo', {
        yo: YO,
      });
      expect(ninguno.andWhere).toHaveBeenCalledWith('l.assignedTo IS NULL');
      expect(uno.andWhere).toHaveBeenCalledWith('l.assignedTo = :responsable', {
        responsable: OTRO,
      });
    });

    it('la búsqueda mira nombre, empresa, correo, teléfono y ciudad, y escapa los comodines', async () => {
      const principal = constructor_({});
      const m = montar([principal, constructor_({})]);
      await m.servicio.listar(consulta({ q: '100%_x' }), YO);
      const [brackets] = llamadas(principal.andWhere).at(-1) as [
        { whereFactory: (qb: Record<string, jest.Mock>) => void },
      ];
      const w: Record<string, jest.Mock> = {};
      for (const f of ['where', 'orWhere']) w[f] = jest.fn().mockReturnValue(w);
      brackets.whereFactory(w);
      const sql = [...llamadas(w.where), ...llamadas(w.orWhere)]
        .map((c) => String(c[0]))
        .join(' | ');
      for (const campo of [
        'contactName',
        'companyName',
        'email',
        'phone',
        'city',
      ]) {
        expect(sql).toContain(`l.${campo} ILIKE`);
      }
      expect(llamada(w.where, 0)[1]).toEqual({ patron: '%100\\%\\_x%' });
    });

    it('con más de 6 dígitos en la búsqueda también compara el teléfono sin formato', async () => {
      const principal = constructor_({});
      const m = montar([principal, constructor_({})]);
      await m.servicio.listar(consulta({ q: '341 555-1212' }), YO);
      const [brackets] = llamadas(principal.andWhere).at(-1) as [
        { whereFactory: (qb: Record<string, jest.Mock>) => void },
      ];
      const w: Record<string, jest.Mock> = {};
      for (const f of ['where', 'orWhere']) w[f] = jest.fn().mockReturnValue(w);
      brackets.whereFactory(w);
      expect(w.orWhere).toHaveBeenCalledWith('l.phone LIKE :digitos', {
        digitos: '%3415551212%',
      });
    });

    it('el rango de fechas es por día de alta, en hora argentina', async () => {
      const principal = constructor_({});
      const m = montar([principal, constructor_({})]);
      await m.servicio.listar(
        consulta({ from: '2026-12-01', to: '2026-12-05' }),
        YO,
      );
      const sql = condiciones(principal);
      expect(sql).toContain('l.createdAt >=');
      expect(sql).toContain('l.createdAt <');
      expect(sql).toContain('America/Argentina/Buenos_Aires');
    });

    it('el conteo por estado ignora el filtro de estado pero respeta los demás', async () => {
      const principal = constructor_({});
      const conteo = constructor_({});
      const m = montar([principal, conteo]);
      await m.servicio.listar(
        consulta({ status: [LeadStatus.NEW], source: [LeadSource.WHATSAPP] }),
        YO,
      );
      expect(condiciones(conteo)).not.toContain('l.status IN');
      expect(condiciones(conteo)).toContain('l.source IN');
    });
  });

  describe('ficha', () => {
    it('trae el lead con sus repetidos y la empresa si es cliente', async () => {
      const lead = unLead({
        status: LeadStatus.CUSTOMER,
        convertedDistributor: {
          distributorId: 'd1',
          name: 'Gas del Litoral',
          slug: 'gas-del-litoral',
        } as never,
        convertedDistributorId: 'd1',
      });
      const anterior = unLead({
        leadId: 'otro',
        status: LeadStatus.DISCARDED,
        discardReason: LeadDiscardReason.NO_BUDGET,
      });
      const m = montar([
        constructor_({ one: lead }),
        constructor_({ many: [anterior] }),
      ]);
      const ficha = await m.servicio.ficha(LEAD_ID);
      expect(ficha.company).toEqual({
        distributorId: 'd1',
        name: 'Gas del Litoral',
        slug: 'gas-del-litoral',
      });
      expect(ficha.formPayload).toEqual({ contactName: 'Laura' });
      expect(ficha.repeated).toEqual([
        {
          leadId: 'otro',
          source: LeadSource.LANDING_FORM,
          status: LeadStatus.DISCARDED,
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ]);
    });

    it('los repetidos excluyen al propio lead', async () => {
      const repetidos = constructor_({});
      const m = montar([constructor_({ one: unLead() }), repetidos]);
      await m.servicio.ficha(LEAD_ID);
      expect(repetidos.andWhere).toHaveBeenCalledWith('l.leadId <> :id', {
        id: LEAD_ID,
      });
    });

    it('un lead que no existe responde 404', async () => {
      const m = montar([constructor_({ one: null })]);
      await expect(m.servicio.ficha(LEAD_ID)).rejects.toMatchObject({
        status: 404,
      });
    });
  });

  describe('historial', () => {
    it('lista los eventos del más nuevo al más viejo con su actor', async () => {
      const evento = {
        eventId: 'e1',
        type: LeadEventType.NOTE,
        fromStatus: null,
        toStatus: null,
        note: 'Hablamos',
        payload: null,
        actor: { userId: YO, fullName: 'Soporte' },
        createdAt: new Date('2026-12-03T00:00:00Z'),
      } as unknown as LeadEvent;
      const eventos = constructor_({ many: [evento as never], total: 1 });
      const m = montar([constructor_({ one: unLead() }), eventos]);
      const r = await m.servicio.historial(LEAD_ID, { limit: 20, offset: 0 });
      expect(r).toEqual({
        items: [
          {
            eventId: 'e1',
            type: LeadEventType.NOTE,
            fromStatus: null,
            toStatus: null,
            note: 'Hablamos',
            payload: null,
            actor: { userId: YO, name: 'Soporte' },
            createdAt: '2026-12-03T00:00:00.000Z',
          },
        ],
        total: 1,
      });
      expect(eventos.orderBy).toHaveBeenCalledWith('e.createdAt', 'DESC');
    });

    it('el de un lead que no existe responde 404', async () => {
      const m = montar([constructor_({ one: null })]);
      await expect(
        m.servicio.historial(LEAD_ID, { limit: 20, offset: 0 }),
      ).rejects.toMatchObject({ status: 404 });
    });
  });

  describe('borradorDeAlta', () => {
    it('precarga empresa, ciudad y el primer administrador', async () => {
      const m = montar([constructor_({ one: unLead() })]);
      await expect(m.servicio.borradorDeAlta(LEAD_ID)).resolves.toEqual({
        leadId: LEAD_ID,
        companyName: 'Gas del Litoral',
        city: 'Posadas',
        adminEmail: 'l@a.com',
        adminName: 'Laura',
        adminPhone: '+5493415551212',
      });
    });

    it('sin empresa usa el nombre de la persona', async () => {
      const m = montar([constructor_({ one: unLead({ companyName: null }) })]);
      await expect(m.servicio.borradorDeAlta(LEAD_ID)).resolves.toMatchObject({
        companyName: 'Laura',
      });
    });

    it.each([LeadStatus.CUSTOMER, LeadStatus.DISCARDED])(
      'un lead %s no se puede convertir (409)',
      async (status) => {
        const m = montar([constructor_({ one: unLead({ status }) })]);
        await expect(m.servicio.borradorDeAlta(LEAD_ID)).rejects.toMatchObject({
          status: 409,
          response: expect.objectContaining({
            code: 'LEAD_NOT_CONVERTIBLE',
          }) as object,
        });
      },
    );
  });

  describe('lote del exporte', () => {
    it('lee de a LOTE_DE_EXPORTE desde donde se le pide', async () => {
      const qb = constructor_({ many: [unLead()], total: 900 });
      const m = montar([qb]);
      const r = await m.servicio.lote({}, YO, 500);
      expect(r.total).toBe(900);
      expect(qb.take).toHaveBeenCalledWith(LOTE_DE_EXPORTE);
      expect(qb.skip).toHaveBeenCalledWith(500);
    });
  });
});
