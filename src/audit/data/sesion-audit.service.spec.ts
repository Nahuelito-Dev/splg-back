import { DataSource } from 'typeorm';
import { SesionAuditService } from './sesion-audit.service';

describe('SesionAuditService', () => {
  let query: jest.Mock;
  let service: SesionAuditService;
  const CUENTA = { user_id: 'u-1', distributor_id: 'd-1' };

  /** Primero busca la cuenta por email; después inserta el asiento. */
  const conCuenta = (cuenta: typeof CUENTA | null) =>
    query
      .mockResolvedValueOnce(cuenta ? [cuenta] : [])
      .mockResolvedValueOnce([]);

  beforeEach(() => {
    query = jest.fn();
    service = new SesionAuditService({ query } as unknown as DataSource);
  });

  const insercion = () => query.mock.calls[1] as [string, unknown[]];
  const detalles = () =>
    JSON.parse(String(insercion()[1][6])) as Array<{
      field: string;
      value: string;
    }>;

  it('un ingreso correcto es la acción Ingreso (6) a nombre de la cuenta y de su distribuidora', async () => {
    conCuenta(CUENTA);
    await service.registrarIngreso({
      ok: true,
      email: 'a@b.com',
      canal: 'panel',
      origen: 'dashboard',
      ip: '10.0.0.1',
    });
    const [sql, params] = insercion();
    expect(sql).toContain("'Sesion'");
    expect(params.slice(1, 6)).toEqual([6, 'u-1', 'd-1', 'u-1', '10.0.0.1']);
    expect(detalles()).toEqual([
      { field: 'email', value: 'a@b.com' },
      { field: 'canal', value: 'panel' },
      { field: 'origen', value: 'dashboard' },
    ]);
  });

  it('un ingreso fallido contra una cuenta existe sin usuario, con la cuenta en el detalle y su distribuidora', async () => {
    conCuenta(CUENTA);
    await service.registrarIngreso({
      ok: false,
      email: 'a@b.com',
      canal: 'app',
      origen: null,
      ip: null,
      motivo: 'credenciales incorrectas',
    });
    const [, params] = insercion();
    // acción, usuario (nulo), distribuidora de la cuenta, record_id = email
    expect(params.slice(1, 5)).toEqual([7, null, 'd-1', 'a@b.com']);
    expect(detalles()).toEqual([
      { field: 'email', value: 'a@b.com' },
      { field: 'canal', value: 'app' },
      { field: 'motivo', value: 'credenciales incorrectas' },
      { field: 'cuenta', value: 'u-1' },
    ]);
  });

  it('un ingreso fallido contra un email que no existe no lleva cuenta ni distribuidora', async () => {
    conCuenta(null);
    await service.registrarIngreso({
      ok: false,
      email: 'nadie@b.com',
      canal: 'app',
      origen: null,
      ip: null,
      motivo: 'credenciales incorrectas',
    });
    const [, params] = insercion();
    expect(params.slice(1, 5)).toEqual([7, null, null, 'nadie@b.com']);
    expect(detalles().map((d) => d.field)).toEqual([
      'email',
      'canal',
      'motivo',
    ]);
  });

  it('si la auditoría falla no rompe el ingreso', async () => {
    query.mockRejectedValue(new Error('base caída'));
    await expect(
      service.registrarIngreso({
        ok: true,
        email: 'a@b.com',
        canal: 'app',
        origen: null,
        ip: null,
      }),
    ).resolves.toBeUndefined();
  });
  describe('registrarSalida', () => {
    const SALIDA = {
      userId: 'u-1',
      email: 'a@b.com',
      canal: 'panel' as const,
      origen: 'panel-app',
      ip: '10.0.0.1',
      todosLosDispositivos: false,
    };

    it('es la acción Salida (8) a nombre de la cuenta y de su distribuidora', async () => {
      conCuenta(CUENTA);
      await service.registrarSalida(SALIDA);
      const [sql, params] = insercion();
      expect(sql).toContain("'Sesion'");
      expect(params.slice(1, 6)).toEqual([8, 'u-1', 'd-1', 'u-1', '10.0.0.1']);
      expect(detalles()).toEqual([
        { field: 'email', value: 'a@b.com' },
        { field: 'canal', value: 'panel' },
        { field: 'origen', value: 'panel-app' },
        { field: 'alcance', value: 'este dispositivo' },
      ]);
    });

    it('busca la distribuidora por el id de la cuenta, no por el correo', async () => {
      conCuenta(CUENTA);
      await service.registrarSalida(SALIDA);
      const [sql, params] = query.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('u.user_id = $1::uuid');
      expect(params).toEqual(['u-1']);
    });

    it('el reemplazo por otro ingreso queda con su motivo en el detalle', async () => {
      conCuenta(CUENTA);
      await service.registrarSalida({ ...SALIDA, motivo: 'replaced' });
      const [, params] = insercion();
      expect(params.slice(1, 2)).toEqual([8]);
      expect(detalles()).toEqual([
        { field: 'email', value: 'a@b.com' },
        { field: 'canal', value: 'panel' },
        { field: 'origen', value: 'panel-app' },
        { field: 'alcance', value: 'este dispositivo' },
        { field: 'motivo', value: 'replaced' },
      ]);
    });

    it('salir de todos los dispositivos queda en el detalle', async () => {
      conCuenta(null);
      await service.registrarSalida({
        ...SALIDA,
        origen: null,
        todosLosDispositivos: true,
      });
      const [, params] = insercion();
      // Sin perfil de admin ni de chofer (un cliente): sin distribuidora.
      expect(params.slice(1, 5)).toEqual([8, 'u-1', null, 'u-1']);
      expect(detalles()).toEqual([
        { field: 'email', value: 'a@b.com' },
        { field: 'canal', value: 'panel' },
        { field: 'alcance', value: 'todos los dispositivos' },
      ]);
    });

    it('si la auditoría falla no rompe la salida', async () => {
      query.mockRejectedValue(new Error('base caída'));
      await expect(service.registrarSalida(SALIDA)).resolves.toBeUndefined();
    });
  });
});
