import { BadRequestException } from '@nestjs/common';
import { QueryTrafficFineDto } from '../../fleet-expense/dto/traffic-fine.dto';
import {
  QueryOrdersDto,
  QueryOrdersV1Dto,
} from '../../order/dto/query-orders.dto';
import { auditContext } from '../../audit/data/audit-context';
import { texto } from './columnas';
import { fuente, porOffset, SinFiltros } from './fuente';

describe('fuente', () => {
  it('rechaza un filtro que el listado no tiene', async () => {
    const f = fuente<SinFiltros, { a: string }>({
      recurso: 'x',
      descripcion: 'x',
      query: SinFiltros,
      leer: () => Promise.resolve({ filas: [], total: 0 }),
      columnas: [texto('A', (r) => r.a)],
    });

    await expect(f.preparar({ foo: '1' }, 'd1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('valida los filtros con el DTO del listado', async () => {
    const f = fuente<QueryOrdersDto, { a: string }>({
      recurso: 'x',
      descripcion: 'x',
      query: QueryOrdersDto,
      paginar: porOffset,
      leer: () => Promise.resolve({ filas: [], total: 0 }),
      columnas: [texto('A', (r) => r.a)],
    });

    await expect(
      f.preparar({ status: 'no-existe' }, 'd1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('la v2 congelada valida con sus filtros: lo sumado después sólo entra por la v3', async () => {
    const leer = jest.fn().mockResolvedValue({ filas: [], total: 0 });
    const f = fuente<QueryOrdersDto, { a: string }>({
      recurso: 'x',
      descripcion: 'x',
      query: QueryOrdersDto,
      queryV2: QueryOrdersV1Dto,
      paginar: porOffset,
      leer,
      columnas: [texto('A', (r) => r.a)],
    });

    await expect(
      f.preparar({ awaitingAdmin: 'true' }, 'd1', '2'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      f.preparar({ status: 'pending' }, 'd1', '2'),
    ).resolves.toBeDefined();
    const consulta = await f.preparar({ awaitingAdmin: 'true' }, 'd1', '3');
    await consulta.leer(0, 10);
    expect(leer).toHaveBeenLastCalledWith(
      expect.objectContaining({ awaitingAdmin: true }),
      'd1',
    );
  });

  it('ignora limit, offset y page del cliente y pagina por su cuenta', async () => {
    const leer = jest.fn().mockResolvedValue({ filas: [{ a: 'x' }], total: 1 });
    const f = fuente<QueryTrafficFineDto, { a: string }>({
      recurso: 'x',
      descripcion: 'x',
      query: QueryTrafficFineDto,
      paginar: porOffset,
      leer,
      columnas: [texto('A', (r) => r.a)],
    });

    const consulta = await f.preparar(
      { limit: '1', offset: '99', page: '7' },
      'd1',
    );
    const lote = await consulta.leer(1000, 500);

    expect(leer).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 500, offset: 1000 }),
      'd1',
    );
    expect(lote).toEqual({ filas: [['x']], total: 1 });
    expect(consulta.paginada).toBe(true);
  });

  it('un listado sin paginar no recibe página y se marca como no paginado', async () => {
    const leer = jest.fn().mockResolvedValue({ filas: [], total: 0 });
    const f = fuente<SinFiltros, { a: string }>({
      recurso: 'x',
      descripcion: 'x',
      query: SinFiltros,
      leer,
      columnas: [texto('A', (r) => r.a)],
    });

    const consulta = await f.preparar({}, 'd1');

    expect(consulta.paginada).toBe(false);
    expect(f.encabezados).toEqual([{ titulo: 'A', tipo: 'texto', ancho: 28 }]);
  });

  describe('en modo soporte', () => {
    const f = fuente<SinFiltros, { phone: string; bankCbu: string }>({
      recurso: 'x',
      descripcion: 'x',
      query: SinFiltros,
      leer: () =>
        Promise.resolve({
          filas: [{ phone: '3764123456', bankCbu: '0000003100010000000001' }],
          total: 1,
        }),
      columnas: [texto('Tel', (r) => r.phone), texto('CBU', (r) => r.bankCbu)],
    });
    const conAlcance = async (alcance?: string[]) => {
      const consulta = await auditContext.run(
        {
          userId: 'u',
          ip: null,
          distributorId: 'd1',
          soporte: alcance && { alcance, vence: new Date() },
        },
        () => f.preparar({}, 'd1'),
      );
      // Los lotes se leen mientras se escribe el archivo, fuera del contexto.
      return (await consulta.leer(0, 10)).filas[0];
    };

    it('sin `personal_data` oculta lo personal y lo bancario', async () => {
      expect(await conAlcance(['exports'])).toEqual(['****56', '****0001']);
    });
    it('con `personal_data` sólo lo bancario', async () => {
      expect(await conAlcance(['exports', 'personal_data'])).toEqual([
        '3764123456',
        '****0001',
      ]);
    });
    it('fuera del modo soporte el exporte sale como siempre', async () => {
      expect(await conAlcance()).toEqual([
        '3764123456',
        '0000003100010000000001',
      ]);
    });
  });
});
