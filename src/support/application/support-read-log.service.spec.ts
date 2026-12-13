import { Logger } from '@nestjs/common';
import { SupportAccess } from '../entities/support-access.entity';
import { auditContext } from '../../audit/data/audit-context';
import {
  SupportReadLogService,
  depurarQuery,
} from './support-read-log.service';

describe('SupportReadLogService', () => {
  const insert = jest.fn().mockResolvedValue(undefined);
  const getRepository = jest.fn(() => ({ insert }));
  const service = new SupportReadLogService({ getRepository } as never);

  beforeEach(() => insert.mockClear());

  it('guarda una fila depurada y no duplica el request', async () => {
    const request = {
      supportSession: { id: 's1', distributorId: 'd1', scope: [] },
      user: { user_id: 'u1' },
      method: 'GET',
      route: { path: '/api/v3/orders/:id' },
      params: { id: 'b3f1c2d4-1234-4abc-8def-123456789012' },
      query: { term: 'secreto', state: 'open' },
      ip: '127.0.0.1',
    };
    service.registrar(request as never, 200, { items: [1, 2] });
    await Promise.resolve();
    service.registrar(request as never, 200);
    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        supportSessionId: 's1',
        path: '/api/v3/orders/:id',
        resourceId: 'b3f1c2d4-1234-4abc-8def-123456789012',
        items: 2,
        query: { term: '(filtro, 7 caracteres)', state: 'open' },
      }),
    );
  });

  it('escribe fuera del contexto de soporte del request (si no, ActorEnLaBase lo rechaza: riesgo R2)', async () => {
    let contextoAlEscribir: unknown = 'sin llamar';
    insert.mockImplementationOnce(() => {
      contextoAlEscribir = auditContext.getStore();
      return Promise.resolve(undefined);
    });
    const request = {
      supportSession: { id: 's2', distributorId: 'd1', scope: [] },
      user: { user_id: 'u1' },
      method: 'GET',
      route: { path: '/api/v3/customers' },
      params: {},
      query: {},
      ip: '127.0.0.1',
    };
    auditContext.run(
      {
        userId: 'u1',
        ip: null,
        distributorId: 'd1',
        soporte: { alcance: [], vence: new Date() },
      },
      () => service.registrar(request as never, 200),
    );
    await Promise.resolve();
    expect(contextoAlEscribir).toBeUndefined();
  });

  it('no guarda búsquedas ni filtros que pueden traer datos de personas', () => {
    expect(
      depurarQuery({
        q: 'dato privado',
        email: 'persona@ejemplo.com',
        'phone[eq]': '3764123456',
        page: '2',
        status: ['open', 'done'],
        filtro: { a: 1 },
      }),
    ).toEqual({
      q: '(filtro, 12 caracteres)',
      email: '(filtro, 19 caracteres)',
      'phone[eq]': '(filtro, 10 caracteres)',
      page: '2',
      status: ['open', 'done'],
      filtro: '(filtro compuesto)',
    });
  });

  it('en GraphQL el recurso es el campo consultado', async () => {
    service.registrar(
      {
        supportSession: { id: 's3', distributorId: 'd1', scope: [] },
        user: { user_id: 'u1' },
        method: 'POST',
        route: { path: '/api/graphql' },
        params: {},
        query: {},
      } as never,
      200,
      undefined,
      { fieldName: 'salesSummary' },
    );
    await Promise.resolve();
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        resource: 'salesSummary',
        path: '/api/graphql',
      }),
    );
  });

  it('una clave permitida con un valor que parece un dato personal tampoco se guarda', () => {
    expect(
      depurarQuery({
        from: 'ana@ejemplo.com',
        status: '3764123456',
        to: '2026-12-05T10:00:00.000Z',
        sort: 'createdAt',
        state: 'b3f1c2d4-1234-4abc-8def-123456789012',
        type: 'con espacios',
      }),
    ).toEqual({
      from: '(filtro, 15 caracteres)',
      status: '(filtro, 10 caracteres)',
      to: '2026-12-05T10:00:00.000Z',
      sort: 'createdAt',
      state: 'b3f1c2d4-1234-4abc-8def-123456789012',
      type: '(filtro, 12 caracteres)',
    });
  });

  it('en GraphQL asienta una fila por campo raíz, sin repetir el mismo campo', async () => {
    const request = {
      supportSession: { id: 's4', distributorId: 'd1', scope: [] },
      user: { user_id: 'u1' },
      method: 'POST',
      route: { path: '/api/graphql' },
      params: {},
      query: {},
    };
    service.registrar(request as never, 200, undefined, {
      fieldName: 'salesSummary',
    });
    service.registrar(request as never, 400, undefined, {
      fieldName: 'fleetStats',
    });
    service.registrar(request as never, 500, undefined, {
      fieldName: 'salesSummary',
    });
    await Promise.resolve();
    expect(insert).toHaveBeenCalledTimes(2);
    expect(insert).toHaveBeenLastCalledWith(
      expect.objectContaining({ resource: 'fleetStats', statusCode: 400 }),
    );
  });

  it('inserta con la entidad SupportAccess y sus propiedades (no con nombres de columna)', async () => {
    service.registrar(
      {
        supportSession: { id: 's5', distributorId: 'd1', scope: [] },
        user: { user_id: 'u1' },
        method: 'GET',
        route: { path: '/api/v3/orders' },
        params: {},
        query: {},
      } as never,
      200,
    );
    await Promise.resolve();
    expect(getRepository).toHaveBeenCalledWith(SupportAccess);
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        supportSessionId: 's5',
        distributorId: 'd1',
        userId: 'u1',
        httpMethod: 'GET',
        statusCode: 200,
      }),
    );
  });

  it.each([
    [[1, 2, 3], 3],
    [{ orders: [1, 2], total: 9, limit: 10 }, 2],
    [{ items: [1], extra: [1, 2] }, 1],
    [{ a: [1], b: [2] }, null],
    [{ total: 3 }, null],
  ])(
    'cuenta los registros del listado %j → %p',
    async (respuesta, esperado) => {
      service.registrar(
        {
          supportSession: { id: 's6', distributorId: 'd1', scope: [] },
          user: { user_id: 'u1' },
          method: 'GET',
          route: { path: '/api/v3/orders' },
          params: {},
          query: {},
        } as never,
        200,
        respuesta,
      );
      await Promise.resolve();
      expect(insert).toHaveBeenLastCalledWith(
        expect.objectContaining({ items: esperado }),
      );
    },
  );

  it('sin usuario en el request no inserta y lo deja como error, no en silencio', () => {
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    service.registrar(
      {
        supportSession: { id: 's8', distributorId: 'd1', scope: [] },
        method: 'GET',
        route: { path: '/api/v3/orders' },
        params: {},
        query: {},
      } as never,
      200,
    );
    expect(insert).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('s8'));
    error.mockRestore();
  });

  it.each([
    [{ email: 'ana@ejemplo.com' }, null],
    [{ phoneNumber: '+5493764123456' }, null],
    [{ slug: 'ana-perez' }, null],
    [{ id: 'no-es-un-uuid' }, null],
    [{ process: 'fleet_alerts' }, 'fleet_alerts'],
    [
      {
        ownerType: 'customer',
        ownerId: 'b3f1c2d4-1234-4abc-8def-123456789012',
      },
      'b3f1c2d4-1234-4abc-8def-123456789012',
    ],
    [undefined, null],
  ])(
    'del camino %j sólo guarda un id, nunca un dato personal',
    async (params, esperado) => {
      service.registrar(
        {
          supportSession: { id: 's9', distributorId: 'd1', scope: [] },
          user: { user_id: 'u1' },
          method: 'GET',
          route: { path: '/api/v1/users/email/:email' },
          params,
          query: {},
        } as never,
        200,
      );
      await Promise.resolve();
      expect(insert).toHaveBeenLastCalledWith(
        expect.objectContaining({ resourceId: esperado }),
      );
    },
  );

  it('un error síncrono al armar el insert no llega a la respuesta y se reintenta sin detalle', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    getRepository.mockImplementationOnce(() => {
      throw new Error('sin metadata');
    });
    expect(() =>
      service.registrar(
        {
          supportSession: { id: 's10', distributorId: 'd1', scope: [] },
          user: { user_id: 'u1' },
          method: 'GET',
          route: { path: '/api/v3/orders' },
          params: {},
          query: {},
        } as never,
        200,
      ),
    ).not.toThrow();
    await new Promise(setImmediate);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('sin metadata'));
    warn.mockRestore();
  });

  it('en GraphQL el mismo campo pedido con dos alias son dos lecturas', async () => {
    const request = {
      supportSession: { id: 's11', distributorId: 'd1', scope: [] },
      user: { user_id: 'u1' },
      method: 'POST',
      originalUrl: '/api/graphql',
      params: {},
      query: {},
    };
    for (const key of ['a', 'b', 'a'])
      service.registrar(request as never, 200, undefined, {
        fieldName: 'salesSummary',
        path: { key },
      });
    await Promise.resolve();
    expect(insert).toHaveBeenCalledTimes(2);
    expect(insert).toHaveBeenLastCalledWith(
      expect.objectContaining({ resource: 'salesSummary' }),
    );
  });

  it('el nombre de un filtro tampoco guarda datos personales ni rompe el jsonb', () => {
    const CLAVE = '(filtro sin nombre válido)';
    expect(depurarQuery({ 'ana@ejemplo.com': '1' })).toEqual({
      [CLAVE]: '(filtro, 1 caracteres)',
    });
    expect(depurarQuery({ '3764123456': '' })).toEqual({
      [CLAVE]: '(filtro, 0 caracteres)',
    });
    expect(JSON.stringify(depurarQuery({ '\u0000': 'x' }))).not.toContain(
      '\\u0000',
    );
    const muchos = Object.fromEntries(
      Array.from({ length: 200 }, (_, i) => [`f${i}`, 'x']),
    );
    expect(Object.keys(depurarQuery(muchos) ?? {})).toHaveLength(30);
  });

  it.each(['351-555-1234', '12.345.678', '20-12345678-3', '2026-3764-12'])(
    '%s no se guarda ni como nombre ni como valor de un filtro',
    (dato) => {
      expect(
        JSON.stringify(depurarQuery({ [dato]: 'x', status: dato, from: dato })),
      ).not.toContain(dato);
    },
  );

  it.each(['2026-12-12', '2026-12-12T10:00:00-03:00', '25'])(
    'una fecha o un número corto (%s) se guarda tal cual',
    (valor) => {
      expect(depurarQuery({ from: valor })).toEqual({ from: valor });
    },
  );

  it('si la fila completa no entra, la lectura queda igual sin el detalle; si tampoco, es un error', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const request = () =>
      ({
        supportSession: { id: 's12', distributorId: 'd1', scope: [] },
        user: { user_id: 'u1' },
        method: 'GET',
        route: { path: '/api/v3/orders' },
        params: {},
        query: { page: '1' },
        ip: '127.0.0.1',
      }) as never;
    insert.mockRejectedValueOnce(new Error('fila inválida'));
    service.registrar(request(), 200);
    await new Promise(setImmediate);
    expect(insert).toHaveBeenCalledTimes(2);
    expect(insert).toHaveBeenLastCalledWith(
      expect.objectContaining({
        supportSessionId: 's12',
        path: '/api/v3/orders',
        statusCode: 200,
        query: null,
        ip: null,
      }),
    );
    expect(error).not.toHaveBeenCalled();
    insert
      .mockRejectedValueOnce(new Error('sin base'))
      .mockRejectedValueOnce(new Error('sin base'));
    service.registrar(request(), 200);
    await new Promise(setImmediate);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('s12'));
    warn.mockRestore();
    error.mockRestore();
  });

  it('en GraphQL la ruta es la del endpoint, no la de Express', async () => {
    service.registrar(
      {
        supportSession: { id: 's7', distributorId: 'd1', scope: [] },
        user: { user_id: 'u1' },
        method: 'POST',
        route: { path: '/' },
        originalUrl: '/api/graphql?x=1',
        params: {},
        query: {},
      } as never,
      200,
      undefined,
      { fieldName: 'salesSummary' },
    );
    await Promise.resolve();
    expect(insert).toHaveBeenLastCalledWith(
      expect.objectContaining({ path: '/api/graphql' }),
    );
  });

  it.each([
    ['sin el alcance, la respuesta salió enmascarada', [], 200, false, true],
    [
      'con `personal_data` salió en claro',
      ['personal_data'],
      200,
      false,
      false,
    ],
    ['un PDF no se enmascara', ['files'], 200, true, false],
    ['un rechazo no entregó datos', [], 403, false, false],
  ])('%s', async (_caso, scope, status, entregaArchivo, masked) => {
    const insert = jest.fn().mockResolvedValue(undefined);
    const service = new SupportReadLogService({
      getRepository: () => ({ insert }),
    } as never);
    service.registrar(
      {
        supportSession: { id: 's20', distributorId: 'd1', scope },
        user: { user_id: 'u1' },
        method: 'GET',
        path: '/api/v3/customers',
        params: {},
        query: {},
      } as never,
      status,
      {},
      undefined,
      entregaArchivo,
    );
    await new Promise((r) => setImmediate(r));
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ masked }));
  });

  it('los archivos entregados quedan en una fila aparte, con cuántos fueron', async () => {
    const insert = jest.fn().mockResolvedValue(undefined);
    const service = new SupportReadLogService({
      getRepository: () => ({ insert }),
    } as never);
    const soporte = { alcance: ['files'], vence: new Date(), archivos: 3 };
    const request = {
      supportSession: { id: 's21', distributorId: 'd1', scope: ['files'] },
      user: { user_id: 'u1' },
      method: 'GET',
      path: '/api/v3/cars',
      params: {},
      query: {},
    } as never;
    auditContext.run(
      { userId: 'u1', ip: null, distributorId: 'd1', soporte },
      () => service.registrar(request, 200, [{}, {}]),
    );
    await new Promise((r) => setImmediate(r));
    expect(insert).toHaveBeenCalledTimes(2);
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({ resource: 'cars', items: 2 }),
    );
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({ resource: 'file', items: 3, masked: false }),
    );
  });
});
