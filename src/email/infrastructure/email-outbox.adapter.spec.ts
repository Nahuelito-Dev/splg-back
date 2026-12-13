import { ModuleRef } from '@nestjs/core';
import { EntityManager, Repository } from 'typeorm';
import { EmailOutbox } from '../outbox/entities/email-outbox.entity';
import { EmailOutboxAdapter } from './email-outbox.adapter';

interface Insercion {
  values: jest.Mock;
  execute: jest.Mock;
}

/** Un manager de TypeORM que sólo recuerda lo que se le insertó. */
function manager(raw: unknown[] = [{ email_outbox_id: 'fila-1' }]) {
  const insercion: Insercion = {
    values: jest.fn(),
    execute: jest.fn().mockResolvedValue({ raw }),
  };
  const qb = {
    insert: () => qb,
    into: () => qb,
    values: (v: unknown) => {
      insercion.values(v);
      return qb;
    },
    orIgnore: () => qb,
    returning: () => qb,
    execute: insercion.execute,
  };
  const m = {
    createQueryBuilder: jest.fn(() => qb),
    query: jest.fn().mockResolvedValue([{ distributor_id: 'dist-del-pedido' }]),
  };
  return { m: m as unknown as EntityManager, insercion, bruto: m };
}

function armar() {
  const propio = manager();
  const intentarYa = jest.fn().mockResolvedValue({});
  const moduleRef = {
    get: jest.fn().mockReturnValue({ intentarYa }),
  } as unknown as ModuleRef;
  const repo = { manager: propio.m } as unknown as Repository<EmailOutbox>;
  return {
    adaptador: new EmailOutboxAdapter(repo, moduleRef),
    propio,
    intentarYa,
    moduleRef,
  };
}

const espera = () => new Promise((r) => setImmediate(r));

describe('EmailOutboxAdapter', () => {
  const base = {
    to: 'Cliente@Dominio.com ',
    subject: 'Asunto',
    html: '<p>hola</p>',
    text: 'hola',
  };

  it('guarda el correo en la cola con el destino enmascarado, el tipo y la vigencia del catálogo', async () => {
    const { adaptador, propio } = armar();
    await adaptador.send({
      ...base,
      registro: { type: 'ADMIN_NOTIFICATION', distributorId: 'dist-1' },
    });
    const [fila] = propio.insercion.values.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(fila).toMatchObject({
      distributorId: 'dist-1',
      type: 'ADMIN_NOTIFICATION',
      recipientEmail: 'Cliente@Dominio.com',
      recipientMasked: 'C***@Dominio.com',
      subject: 'Asunto',
      html: '<p>hola</p>',
      text: 'hola',
      credential: false,
      template: null,
      priority: 1,
    });
    const vigencia = (fila.expiresAt as Date).getTime() - Date.now();
    expect(vigencia).toBeGreaterThan(47 * 3_600_000);
    expect(vigencia).toBeLessThanOrEqual(48 * 3_600_000);
  });

  it('con la transacción del llamador (manager) inserta con ESA y no con la propia', async () => {
    const { adaptador, propio } = armar();
    const delLlamador = manager();
    await adaptador.send({ ...base, manager: delLlamador.m });
    expect(delLlamador.insercion.values).toHaveBeenCalledTimes(1);
    expect(propio.insercion.values).not.toHaveBeenCalled();
  });

  it('si la transacción del llamador falla al insertar, el error le llega (no se traga)', async () => {
    const { adaptador } = armar();
    const delLlamador = manager();
    delLlamador.insercion.execute.mockRejectedValueOnce(
      new Error('tx abortada'),
    );
    await expect(
      adaptador.send({ ...base, manager: delLlamador.m }),
    ).rejects.toThrow('tx abortada');
  });

  it('sin dedupeKey arma una clave estable en el minuto: lo mismo dos veces da la misma clave', async () => {
    const { adaptador, propio } = armar();
    await adaptador.send({ ...base, registro: { type: 'WELCOME' } });
    await adaptador.send({ ...base, registro: { type: 'WELCOME' } });
    await adaptador.send({
      ...base,
      subject: 'Otro asunto',
      registro: { type: 'WELCOME' },
    });
    const claves = propio.insercion.values.mock.calls.map(
      ([v]) => (v as { dedupeKey: string }).dedupeKey,
    );
    expect(claves[0]).toMatch(/^auto:WELCOME:[0-9a-f]{40}$/);
    expect(claves[1]).toBe(claves[0]);
    expect(claves[2]).not.toBe(claves[0]);
  });

  it('usa la dedupeKey del llamador', async () => {
    const { adaptador, propio } = armar();
    await adaptador.send({ ...base, dedupeKey: 'admin-notification:n1:u1' });
    expect(
      (propio.insercion.values.mock.calls as unknown[][])[0][0],
    ).toMatchObject({
      dedupeKey: 'admin-notification:n1:u1',
    });
  });

  it('un correo con credencial guarda la plantilla y los datos, sin html ni enlace', async () => {
    const { adaptador, propio } = armar();
    await adaptador.send({
      to: 'a@b.com',
      subject: 'Recuperá tu contraseña',
      html: '<a href="https://app/reset?oobCode=SECRETO">link</a>',
      text: 'https://app/reset?oobCode=SECRETO',
      credencial: { template: 'password-reset', params: { email: 'a@b.com' } },
      registro: { type: 'PASSWORD_RESET' },
    });
    const [fila] = propio.insercion.values.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(fila).toMatchObject({
      credential: true,
      template: 'password-reset',
      params: { email: 'a@b.com' },
      html: null,
      text: null,
      priority: 0,
    });
    expect(JSON.stringify(fila)).not.toMatch(/oobCode|https?:\/\//);
  });

  it('rechaza un correo sin contenido', async () => {
    const { adaptador } = armar();
    await expect(
      adaptador.send({ to: 'a@b.com', subject: 's', html: '' }),
    ).rejects.toThrow('no tiene contenido');
  });

  it('sin distribuidora pero con pedido, la busca por el pedido', async () => {
    const { adaptador, propio } = armar();
    await adaptador.send({
      ...base,
      registro: { type: 'REVISIT_NOTICE', orderId: 'o1' },
    });
    expect(
      (propio.insercion.values.mock.calls as unknown[][])[0][0],
    ).toMatchObject({
      distributorId: 'dist-del-pedido',
      relatedOrderId: 'o1',
    });
  });

  it('si falla la consulta de la distribuidora del pedido, el error se propaga y no se encola como de plataforma', async () => {
    const { adaptador, propio } = armar();
    propio.bruto.query.mockRejectedValue(new Error('base caída'));
    await expect(
      adaptador.send({
        ...base,
        registro: { type: 'REVISIT_NOTICE', orderId: 'o1' },
      }),
    ).rejects.toThrow('base caída');
    expect(propio.insercion.values).not.toHaveBeenCalled();
  });

  it('rechaza antes del insert una credencial con un enlace, un token o datos que la plantilla no lleva', async () => {
    const { adaptador, propio } = armar();
    await expect(
      adaptador.send({
        to: 'a@b.com',
        subject: 's',
        html: '',
        credencial: {
          template: 'password-reset',
          params: { email: 'a@b.com', resetLink: 'https://x/?oobCode=1' },
        },
      }),
    ).rejects.toThrow('no puede guardarse');
    await expect(
      adaptador.send({
        to: 'a@b.com',
        subject: 's',
        html: '',
        credencial: {
          template: 'email-verification',
          params: { displayName: 'https://x/?oobCode=1' },
        },
      }),
    ).rejects.toThrow('enlace o un token');
    await expect(
      adaptador.send({
        to: 'a@b.com',
        subject: 's',
        html: '',
        credencial: { template: 'welcome', params: {} },
      }),
    ).rejects.toThrow('no está habilitada');
    expect(propio.insercion.values).not.toHaveBeenCalled();
  });

  describe('camino rápido', () => {
    it('lo de prioridad 0 sin transacción se adelanta al trabajador', async () => {
      const { adaptador, intentarYa } = armar();
      await adaptador.send({
        to: 'a@b.com',
        subject: 's',
        html: '',
        credencial: { template: 'password-reset', params: {} },
        registro: { type: 'PASSWORD_RESET' },
      });
      await espera();
      expect(intentarYa).toHaveBeenCalledWith('fila-1');
    });

    it('con transacción del llamador no se adelanta (todavía no está confirmada)', async () => {
      const { adaptador, intentarYa } = armar();
      await adaptador.send({
        ...base,
        manager: manager().m,
        registro: { type: 'PASSWORD_RESET' },
      });
      await espera();
      expect(intentarYa).not.toHaveBeenCalled();
    });

    it('lo operativo espera el tic', async () => {
      const { adaptador, intentarYa } = armar();
      await adaptador.send({ ...base, registro: { type: 'STOCK_ALERT' } });
      await espera();
      expect(intentarYa).not.toHaveBeenCalled();
    });

    it('un correo ya encolado (clave repetida) no se adelanta', async () => {
      const propio = manager([]);
      const intentarYa = jest.fn();
      const adaptador = new EmailOutboxAdapter(
        { manager: propio.m } as unknown as Repository<EmailOutbox>,
        { get: () => ({ intentarYa }) } as unknown as ModuleRef,
      );
      await adaptador.send({ ...base, registro: { type: 'PASSWORD_RESET' } });
      await espera();
      expect(intentarYa).not.toHaveBeenCalled();
    });

    it('si el trabajador falla al adelantar, send ya resolvió y no lanza', async () => {
      const { adaptador, intentarYa } = armar();
      intentarYa.mockRejectedValue(new Error('x'));
      await expect(
        adaptador.send({ ...base, registro: { type: 'PASSWORD_RESET' } }),
      ).resolves.toBeUndefined();
      await espera();
    });
  });
});
