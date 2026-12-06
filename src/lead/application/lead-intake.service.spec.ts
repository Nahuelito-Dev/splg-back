import { ConfigService } from '@nestjs/config';
import { llamada, llamadas } from '../testing/llamadas';
import type { DataSource } from 'typeorm';
import { firmarIngesta } from '../domain/firma-de-ingesta';
import { claveDeRepetidos } from '../domain/lead-contacto';
import {
  ESTADOS_ABIERTOS,
  LeadEventType,
  LeadIngestOutcome,
  LeadSource,
  LeadStatus,
} from '../domain/lead.enums';
import { LeadEvent } from '../entities/lead-event.entity';
import { LeadIngest } from '../entities/lead-ingest.entity';
import { Lead } from '../entities/lead.entity';
import { TOPE_DEL_CUERPO_BYTES } from '../presentation/limite-del-cuerpo';
import { LeadIntakeService } from './lead-intake.service';
import type { LeadNoticesService } from './lead-notices.service';

const SECRETO = 'secreto-de-prueba-de-16-o-mas';
const CLAVE = '5c0d9b8e-6a3e-4d6c-9a0e-2f7b6a1d9c11';
const AVISO_GUARDADO = { notificationId: 'aviso-1' };
const LEAD_ID = '9b1d7a52-1a3e-4d6c-9a0e-2f7b6a1d9c22';

const CUERPO = {
  contactName: 'Laura Gómez',
  companyName: 'Gas del Litoral',
  city: 'Posadas',
  driversCount: 4,
  email: ' Laura@GasDelLitoral.com ',
  phone: '0376 15 456 7890',
  message: 'Quiero una demo',
  utm: { utmSource: 'google', utmMedium: 'cpc' },
  campoNuevo: 'lo que mañana sume el formulario',
};

function pedido(
  cuerpo: unknown = CUERPO,
  cambios: Partial<Parameters<LeadIntakeService['ingestar']>[0]> = {},
) {
  const crudo = Buffer.from(JSON.stringify(cuerpo));
  const marca = String(Math.floor(Date.now() / 1000));
  return {
    cuerpoCrudo: crudo,
    cuerpo,
    firma: `sha256=${firmarIngesta(SECRETO, marca, '', crudo)}`,
    marcaDeTiempo: marca,
    idempotencyKey: CLAVE,
    ...cambios,
  };
}

interface Montaje {
  servicio: LeadIntakeService;
  leads: { save: jest.Mock; create: jest.Mock; createQueryBuilder: jest.Mock };
  eventos: { save: jest.Mock; create: jest.Mock };
  ingestas: { findOneBy: jest.Mock; insert: jest.Mock };
  qb: {
    where: jest.Mock;
    andWhere: jest.Mock;
    orderBy: jest.Mock;
    getOne: jest.Mock;
  };
  avisos: jest.Mocked<
    Pick<
      LeadNoticesService,
      | 'destinatarios'
      | 'encolarCorreo'
      | 'guardarEnLaBandeja'
      | 'empujarAlPanel'
    >
  >;
  manager: { getRepository: jest.Mock; query: jest.Mock };
  dataSource: { transaction: jest.Mock };
}

function montar(secreto: string | null = SECRETO): Montaje {
  const qb = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    getOne: jest.fn().mockResolvedValue(null),
  };
  const leads = {
    create: jest.fn((datos: Partial<Lead>) => ({ ...datos })),
    save: jest.fn((l: Partial<Lead>) =>
      Promise.resolve({ leadId: LEAD_ID, ...l }),
    ),
    createQueryBuilder: jest.fn(() => qb),
  };
  const eventos = {
    create: jest.fn((datos: Partial<LeadEvent>) => ({ ...datos })),
    save: jest.fn((e: Partial<LeadEvent>) =>
      Promise.resolve({ eventId: 'ev-1', ...e }),
    ),
  };
  const ingestas = {
    findOneBy: jest.fn().mockResolvedValue(null),
    insert: jest.fn().mockResolvedValue(undefined),
  };
  const repos = new Map<unknown, unknown>([
    [Lead, leads],
    [LeadEvent, eventos],
    [LeadIngest, ingestas],
  ]);
  const manager = {
    getRepository: jest.fn((entidad: unknown) => repos.get(entidad)),
    query: jest.fn().mockResolvedValue([]),
  };
  const dataSource = {
    manager,
    transaction: jest.fn((cb: (m: typeof manager) => Promise<unknown>) =>
      cb(manager),
    ),
  };
  const avisos = {
    destinatarios: jest.fn().mockResolvedValue(['equipo@orix.com']),
    encolarCorreo: jest.fn().mockResolvedValue(undefined),
    guardarEnLaBandeja: jest.fn().mockResolvedValue(AVISO_GUARDADO),
    empujarAlPanel: jest.fn(),
  };
  const config = {
    get: jest.fn(() => ({ ingestSecret: secreto, notifyEmails: [] })),
  };
  const servicio = new LeadIntakeService(
    dataSource as unknown as DataSource,
    config as unknown as ConfigService,
    avisos as unknown as LeadNoticesService,
  );
  return {
    servicio,
    leads,
    eventos,
    ingestas,
    qb,
    avisos,
    manager,
    dataSource,
  };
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

describe('LeadIntakeService: alta pública firmada', () => {
  describe('seguridad del pedido', () => {
    it('sin secreto configurado responde 503 y no toca nada', async () => {
      const m = montar(null);
      const cuerpo = await rechazo(m.servicio.ingestar(pedido()));
      expect(cuerpo).toMatchObject({
        statusCode: 503,
        code: 'LEADS_INGEST_NOT_CONFIGURED',
      });
      expect(m.manager.getRepository).not.toHaveBeenCalled();
    });

    it('un cuerpo de más de 32 KB responde 413', async () => {
      const m = montar();
      const grande = Buffer.alloc(TOPE_DEL_CUERPO_BYTES + 1, 'a');
      const cuerpo = await rechazo(
        m.servicio.ingestar(pedido(CUERPO, { cuerpoCrudo: grande })),
      );
      expect(cuerpo).toMatchObject({
        statusCode: 413,
        code: 'LEAD_PAYLOAD_TOO_LARGE',
      });
    });

    it.each([
      ['sin firma', { firma: undefined }],
      ['sin marca de tiempo', { marcaDeTiempo: undefined }],
      ['con una firma que no coincide', { firma: `sha256=${'a'.repeat(64)}` }],
    ])('%s responde 401 y no guarda nada', async (_, cambios) => {
      const m = montar();
      const cuerpo = await rechazo(
        m.servicio.ingestar(pedido(CUERPO, cambios)),
      );
      expect(cuerpo).toMatchObject({
        statusCode: 401,
        code: 'LEAD_SIGNATURE_INVALID',
      });
      expect(m.leads.save).not.toHaveBeenCalled();
    });

    it('firmado con otro secreto responde 401', async () => {
      const m = montar();
      const crudo = Buffer.from(JSON.stringify(CUERPO));
      const marca = String(Math.floor(Date.now() / 1000));
      const cuerpo = await rechazo(
        m.servicio.ingestar(
          pedido(CUERPO, {
            firma: `sha256=${firmarIngesta('otro-secreto-de-prueba-123', marca, '', crudo)}`,
            marcaDeTiempo: marca,
          }),
        ),
      );
      expect(cuerpo).toMatchObject({
        statusCode: 401,
        code: 'LEAD_SIGNATURE_INVALID',
      });
    });

    it('un cuerpo distinto del que se firmó responde 401', async () => {
      const m = montar();
      const buena = pedido();
      const cuerpo = await rechazo(
        m.servicio.ingestar({
          ...buena,
          cuerpoCrudo: Buffer.from(
            JSON.stringify({ ...CUERPO, contactName: 'Otra' }),
          ),
        }),
      );
      expect(cuerpo).toMatchObject({ statusCode: 401 });
      expect(m.leads.save).not.toHaveBeenCalled();
    });

    it('con la hora vencida (hace 10 minutos) responde 401 LEAD_SIGNATURE_EXPIRED', async () => {
      const m = montar();
      const crudo = Buffer.from(JSON.stringify(CUERPO));
      const vieja = String(Math.floor(Date.now() / 1000) - 600);
      const cuerpo = await rechazo(
        m.servicio.ingestar(
          pedido(CUERPO, {
            marcaDeTiempo: vieja,
            firma: `sha256=${firmarIngesta(SECRETO, vieja, '', crudo)}`,
          }),
        ),
      );
      expect(cuerpo).toMatchObject({
        statusCode: 401,
        code: 'LEAD_SIGNATURE_EXPIRED',
      });
    });

    it.each([undefined, '', 'no-es-un-uuid'])(
      'la Idempotency-Key %p responde 400 IDEMPOTENCY_KEY_INVALID',
      async (clave) => {
        const m = montar();
        const cuerpo = await rechazo(
          m.servicio.ingestar(pedido(CUERPO, { idempotencyKey: clave })),
        );
        expect(cuerpo).toMatchObject({
          statusCode: 400,
          code: 'IDEMPOTENCY_KEY_INVALID',
        });
      },
    );
  });

  describe('validación del cuerpo', () => {
    it('un cuerpo que no es un objeto responde 400', async () => {
      const m = montar();
      const cuerpo = await rechazo(m.servicio.ingestar(pedido([1, 2])));
      expect(cuerpo).toMatchObject({
        statusCode: 400,
        code: 'LEAD_BODY_INVALID',
      });
    });

    it('sin nombre de contacto responde 400', async () => {
      const m = montar();
      const cuerpo = await rechazo(
        m.servicio.ingestar(pedido({ email: 'a@b.com' })),
      );
      expect(cuerpo).toMatchObject({ statusCode: 400 });
      expect(m.leads.save).not.toHaveBeenCalled();
    });

    it('sin correo ni teléfono responde 400 LEAD_CONTACT_REQUIRED', async () => {
      const m = montar();
      const cuerpo = await rechazo(
        m.servicio.ingestar(pedido({ contactName: 'Laura' })),
      );
      expect(cuerpo).toMatchObject({
        statusCode: 400,
        code: 'LEAD_CONTACT_REQUIRED',
      });
    });

    it('un teléfono que no se puede normalizar responde 400', async () => {
      const m = montar();
      const cuerpo = await rechazo(
        m.servicio.ingestar(pedido({ contactName: 'Laura', phone: '12' })),
      );
      expect(cuerpo).toMatchObject({ statusCode: 400 });
    });

    it('un correo inválido responde 400', async () => {
      const m = montar();
      const cuerpo = await rechazo(
        m.servicio.ingestar(
          pedido({ contactName: 'Laura', email: 'no-es-mail' }),
        ),
      );
      expect(cuerpo).toMatchObject({ statusCode: 400 });
    });
  });

  describe('lead nuevo', () => {
    it('lo guarda normalizado, con el cuerpo completo y las UTM, y avisa', async () => {
      const m = montar();
      const resultado = await m.servicio.ingestar(pedido());

      expect(resultado).toEqual({ leadId: LEAD_ID, created: true });
      const guardado = llamada(m.leads.create, 0)[0] as Partial<Lead>;
      expect(guardado).toMatchObject({
        source: LeadSource.LANDING_FORM,
        status: LeadStatus.NEW,
        contactName: 'Laura Gómez',
        companyName: 'Gas del Litoral',
        email: 'laura@gasdellitoral.com',
        phone: '+5493764567890',
        driversCount: 4,
        utm: { utmSource: 'google', utmMedium: 'cpc' },
        dedupeKey: claveDeRepetidos(
          'laura@gasdellitoral.com',
          '+5493764567890',
        ),
      });
      expect(guardado.formPayload).toEqual(CUERPO);
      expect(m.eventos.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: LeadEventType.CREATED,
          toStatus: LeadStatus.NEW,
          actorUserId: null,
        }),
      );
      expect(m.ingestas.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          idempotencyKey: CLAVE,
          outcome: LeadIngestOutcome.CREATED,
          leadId: LEAD_ID,
        }),
      );
    });

    it('toma un lock por cada medio de contacto, en orden estable', async () => {
      const m = montar();
      await m.servicio.ingestar(pedido());
      const candados = llamadas(m.manager.query).map((c) => c[1]);
      expect(candados).toEqual([
        ['lead:email:laura@gasdellitoral.com'],
        ['lead:phone:+5493764567890'],
      ]);
    });

    it('dos altas con el mismo teléfono y distinto correo comparten un candado: se serializan', async () => {
      const uno = montar();
      const otro = montar();
      await uno.servicio.ingestar(
        pedido({ contactName: 'A', email: 'a@x.com', phone: '341 555 1212' }),
      );
      await otro.servicio.ingestar(
        pedido({ contactName: 'B', email: 'b@y.com', phone: '341 555 1212' }),
      );
      const de = (m: Montaje) =>
        llamadas(m.manager.query).map((c) => (c[1] as string[])[0]);
      const comunes = de(uno).filter((c) => de(otro).includes(c));
      expect(comunes).toEqual(['lead:phone:+5493415551212']);
    });

    it('dos altas con el mismo correo y distinto teléfono también comparten candado', async () => {
      const uno = montar();
      const otro = montar();
      await uno.servicio.ingestar(
        pedido({ contactName: 'A', email: 'a@x.com', phone: '341 555 1212' }),
      );
      await otro.servicio.ingestar(
        pedido({ contactName: 'B', email: 'a@x.com', phone: '376 456 7890' }),
      );
      const de = (m: Montaje) =>
        llamadas(m.manager.query).map((c) => (c[1] as string[])[0]);
      expect(de(uno).filter((c) => de(otro).includes(c))).toEqual([
        'lead:email:a@x.com',
      ]);
    });

    it('con sólo teléfono toma sólo el candado del teléfono', async () => {
      const m = montar();
      await m.servicio.ingestar(
        pedido({ contactName: 'A', phone: '341 555 1212' }),
      );
      expect(llamadas(m.manager.query).map((c) => c[1])).toEqual([
        ['lead:phone:+5493415551212'],
      ]);
    });

    it('encola el correo en la misma transacción y manda la bandeja después', async () => {
      const m = montar();
      await m.servicio.ingestar(pedido());
      expect(m.avisos.encolarCorreo).toHaveBeenCalledWith(
        m.manager,
        expect.objectContaining({ leadId: LEAD_ID }),
        `${LEAD_ID}:created`,
        false,
        ['equipo@orix.com'],
      );
      expect(m.avisos.guardarEnLaBandeja).toHaveBeenCalledWith(
        m.manager,
        expect.objectContaining({ leadId: LEAD_ID }),
        `${LEAD_ID}:created`,
        false,
      );
      expect(m.avisos.empujarAlPanel).toHaveBeenCalledWith(AVISO_GUARDADO);
    });

    it('el aviso de la bandeja se guarda en la transacción y el socket sale después del commit', async () => {
      const m = montar();
      const orden: string[] = [];
      m.avisos.guardarEnLaBandeja.mockImplementation(() => {
        orden.push('guardar');
        return Promise.resolve(AVISO_GUARDADO as never);
      });
      m.avisos.empujarAlPanel.mockImplementation(() => {
        orden.push('empujar');
      });
      m.dataSource.transaction.mockImplementation(
        async (cb: (mgr: unknown) => Promise<unknown>) => {
          const r = await cb(m.manager);
          orden.push('commit');
          return r;
        },
      );
      await m.servicio.ingestar(pedido());
      expect(orden).toEqual(['guardar', 'commit', 'empujar']);
    });

    it('si no se puede guardar el aviso de la bandeja, el alta se deshace y no se empuja nada', async () => {
      const m = montar();
      m.avisos.guardarEnLaBandeja.mockRejectedValue(new Error('base caída'));
      await expect(m.servicio.ingestar(pedido())).rejects.toThrow('base caída');
      expect(m.avisos.empujarAlPanel).not.toHaveBeenCalled();
    });

    it('si el correo no se puede encolar, el alta se deshace y no hay aviso de bandeja', async () => {
      const m = montar();
      m.avisos.encolarCorreo.mockRejectedValue(new Error('base caída'));
      await expect(m.servicio.ingestar(pedido())).rejects.toThrow('base caída');
      expect(m.avisos.empujarAlPanel).not.toHaveBeenCalled();
    });

    it('sin UTM guarda utm en null', async () => {
      const m = montar();
      await m.servicio.ingestar(
        pedido({ contactName: 'Laura', email: 'l@a.com' }),
      );
      expect(llamada(m.leads.create, 0)[0]).toMatchObject({ utm: null });
    });
  });

  describe('repetidos', () => {
    const abierto = {
      leadId: LEAD_ID,
      status: LeadStatus.IN_REVIEW,
      lastActivityAt: new Date('2026-12-01T00:00:00Z'),
    };

    it('con un lead abierto del mismo contacto no crea otro: suma form_resubmitted (200)', async () => {
      const m = montar();
      m.qb.getOne.mockResolvedValue({ ...abierto });
      const resultado = await m.servicio.ingestar(pedido());

      expect(resultado).toEqual({ leadId: LEAD_ID, created: false });
      expect(m.leads.create).not.toHaveBeenCalled();
      const actualizado = llamada(m.leads.save, 0)[0] as Lead;
      expect(actualizado.lastActivityAt.getTime()).toBeGreaterThan(
        abierto.lastActivityAt.getTime(),
      );
      expect(m.eventos.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: LeadEventType.FORM_RESUBMITTED,
          leadId: LEAD_ID,
          note: 'Quiero una demo',
          payload: { form: CUERPO },
          actorUserId: null,
        }),
      );
      expect(m.ingestas.insert).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: LeadIngestOutcome.RESUBMITTED }),
      );
      expect(m.avisos.encolarCorreo).toHaveBeenCalledWith(
        m.manager,
        expect.anything(),
        `${LEAD_ID}:resubmitted:ev-1`,
        true,
        ['equipo@orix.com'],
      );
      expect(m.avisos.guardarEnLaBandeja).toHaveBeenCalledWith(
        m.manager,
        expect.anything(),
        `${LEAD_ID}:resubmitted:ev-1`,
        true,
      );
    });

    it('busca sólo entre los leads abiertos: uno cliente o descartado no absorbe el formulario', async () => {
      const m = montar();
      await m.servicio.ingestar(pedido());
      const [condicion, parametros] = llamada(m.qb.where, 0) as [
        string,
        { abiertos: LeadStatus[] },
      ];
      expect(condicion).toContain('l.status IN');
      expect(parametros.abiertos).toEqual(ESTADOS_ABIERTOS);
      expect(parametros.abiertos).not.toContain(LeadStatus.CUSTOMER);
      expect(parametros.abiertos).not.toContain(LeadStatus.DISCARDED);
    });

    it('si el anterior está cliente o descartado (no aparece abierto) crea uno nuevo con la misma clave de repetidos', async () => {
      const m = montar();
      m.qb.getOne.mockResolvedValue(null);
      const resultado = await m.servicio.ingestar(pedido());
      expect(resultado.created).toBe(true);
      expect(llamada(m.leads.create, 0)[0]).toMatchObject({
        dedupeKey: claveDeRepetidos(
          'laura@gasdellitoral.com',
          '+5493764567890',
        ),
      });
    });
  });

  describe('idempotencia', () => {
    it('la misma clave con el mismo cuerpo devuelve lo mismo sin crear nada', async () => {
      const m = montar();
      const p = pedido();
      await m.servicio.ingestar(p);
      const hashGuardado = (
        llamada(m.ingestas.insert, 0)[0] as { bodyHash: string }
      ).bodyHash;
      m.leads.save.mockClear();
      m.eventos.save.mockClear();
      m.ingestas.findOneBy.mockResolvedValue({
        idempotencyKey: CLAVE,
        bodyHash: hashGuardado,
        outcome: LeadIngestOutcome.CREATED,
        leadId: LEAD_ID,
      });

      const otra = await m.servicio.ingestar(p);

      expect(otra).toEqual({ leadId: LEAD_ID, created: true });
      expect(m.leads.save).not.toHaveBeenCalled();
      expect(m.eventos.save).not.toHaveBeenCalled();
      expect(m.avisos.empujarAlPanel).toHaveBeenCalledTimes(1);
    });

    it('la misma clave con otro cuerpo responde 409 IDEMPOTENCY_KEY_REUSED', async () => {
      const m = montar();
      m.ingestas.findOneBy.mockResolvedValue({
        idempotencyKey: CLAVE,
        bodyHash: 'otro-hash',
        outcome: LeadIngestOutcome.CREATED,
        leadId: LEAD_ID,
      });
      const cuerpo = await rechazo(m.servicio.ingestar(pedido()));
      expect(cuerpo).toMatchObject({
        statusCode: 409,
        code: 'IDEMPOTENCY_KEY_REUSED',
      });
      expect(m.leads.save).not.toHaveBeenCalled();
    });

    it('si otro pedido con la misma clave ganó la carrera, responde lo que respondió ése', async () => {
      const m = montar();
      m.ingestas.insert.mockRejectedValue(
        Object.assign(new Error('duplicate key'), { code: '23505' }),
      );
      let primera = true;
      m.ingestas.findOneBy.mockImplementation(() => {
        if (primera) {
          primera = false;
          return Promise.resolve(null);
        }
        const hash = (llamada(m.ingestas.insert, 0)[0] as { bodyHash: string })
          .bodyHash;
        return Promise.resolve({
          idempotencyKey: CLAVE,
          bodyHash: hash,
          outcome: LeadIngestOutcome.RESUBMITTED,
          leadId: LEAD_ID,
        });
      });

      const resultado = await m.servicio.ingestar(pedido());

      expect(resultado).toEqual({ leadId: LEAD_ID, created: false });
      expect(m.avisos.empujarAlPanel).not.toHaveBeenCalled();
    });

    it('un error de base que no es la clave repetida se propaga', async () => {
      const m = montar();
      m.ingestas.insert.mockRejectedValue(new Error('se cayó'));
      await expect(m.servicio.ingestar(pedido())).rejects.toThrow('se cayó');
    });
  });
});
