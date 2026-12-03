import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { QueryOrdersDto, QueryOrdersV1Dto } from './query-orders.dto';

const consulta = (query: Record<string, string>) =>
  plainToInstance(QueryOrdersDto, query);

describe('QueryOrdersDto · awaitingAdmin', () => {
  it('"true" y "false" del query string son booleanos de verdad', async () => {
    const si = consulta({ awaitingAdmin: 'true' });
    const no = consulta({ awaitingAdmin: 'false' });
    expect(si.awaitingAdmin).toBe(true);
    expect(no.awaitingAdmin).toBe(false);
    expect(await validate(si)).toEqual([]);
    expect(await validate(no)).toEqual([]);
  });

  it('sin el parámetro no filtra', async () => {
    const dto = consulta({});
    expect(dto.awaitingAdmin).toBeUndefined();
    expect(await validate(dto)).toEqual([]);
  });

  it('cualquier otro valor es un 400', async () => {
    for (const valor of ['1', 'si', 'yes', '']) {
      const errores = await validate(consulta({ awaitingAdmin: valor }));
      expect(errores.map((e) => e.property)).toContain('awaitingAdmin');
    }
  });
});

describe('QueryOrdersV1Dto · v1 congelada', () => {
  it('rechaza awaitingAdmin: el filtro existe sólo desde la v3', async () => {
    const dto = plainToInstance(QueryOrdersV1Dto, { awaitingAdmin: 'true' });
    const errores = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    expect(errores.map((e) => e.property)).toEqual(['awaitingAdmin']);
  });

  it('acepta los filtros que ya tenía', async () => {
    const dto = plainToInstance(QueryOrdersV1Dto, {
      status: 'pending',
      from: '2026-12-01',
    });
    expect(
      await validate(dto, { whitelist: true, forbidNonWhitelisted: true }),
    ).toEqual([]);
  });
});
